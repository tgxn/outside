import type { IngestPoint, IngestResult, LivePosition } from "@outside/shared";
import { checkIngestPoint } from "@outside/shared/validators";
import type { AppContext } from "../../context";
import { LIVE_DEFAULTS, liveStep, type LiveState, resolveConfig } from "@outside/pipeline";
import type { ProcessingConfig } from "@outside/shared";
import { keys } from "../../redis";
import { markDirty } from "../processing/service";

// One statement for the whole batch: unnest the columns, insert, skip existing (track_id, ts).
// ts is built from integer ms (exact; no float rounding). RETURNING gives the accepted rows.
const INSERT_SQL = `
INSERT INTO points (track_id, ts, geom, accuracy, altitude, vertical_accuracy, speed, bearing,
                    source, battery, charging, network, activity, activity_confidence, metrics, extra)
SELECT $1,
       timestamptz 'epoch' + u.t * interval '1 millisecond',
       ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326),
       u.acc, u.alt, u.vacc, u.spd, u.brg, u.src, u.batt, u.chg, u.net, u.act, u.act_conf,
       u.metrics::jsonb, u.extra::jsonb
FROM unnest($2::bigint[], $3::float8[], $4::float8[], $5::real[], $6::real[], $7::real[], $8::real[], $9::real[],
            $10::text[], $11::smallint[], $12::boolean[], $13::text[], $14::text[], $15::smallint[],
            $16::text[], $17::text[])
     AS u(t, lat, lon, acc, alt, vacc, spd, brg, src, batt, chg, net, act, act_conf, metrics, extra)
ON CONFLICT (track_id, ts) DO NOTHING
RETURNING (extract(epoch FROM ts) * 1000)::float8 AS ts`;

const STATS_SQL = `
UPDATE tracks
   SET point_count = point_count + $2,
       first_ts = LEAST(first_ts, timestamptz 'epoch' + $3::bigint * interval '1 millisecond'),
       last_ts = GREATEST(last_ts, timestamptz 'epoch' + $4::bigint * interval '1 millisecond'),
       updated_at = now()
 WHERE id = $1`;

const n = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));
const round = (v: number | undefined): number | null => (v === undefined ? null : Math.round(v));

export type IngestOutcome = Omit<IngestResult, "configRev"> & { newest: LivePosition | null };

/**
 * Validate each point on its own (bad points are rejected, not the batch), insert the rest in one
 * idempotent statement, update the track's cached stats and the live position.
 */
export async function ingestPoints(
  ctx: AppContext,
  trackId: string,
  rawPoints: unknown[],
  now = Date.now(),
): Promise<IngestOutcome> {
  const rejected: IngestResult["rejected"] = [];
  const valid: IngestPoint[] = [];
  rawPoints.forEach((raw, index) => {
    const r = checkIngestPoint(raw, now);
    if (r.ok) valid.push(r.point);
    else rejected.push({ index, reason: r.reason });
  });
  if (valid.length === 0) return { accepted: 0, duplicates: 0, rejected, newest: null };

  const params = [
    trackId,
    valid.map((p) => p.ts),
    valid.map((p) => p.lat),
    valid.map((p) => p.lon),
    valid.map((p) => n(p.acc)),
    valid.map((p) => n(p.alt)),
    valid.map((p) => n(p.vacc)),
    valid.map((p) => n(p.spd)),
    valid.map((p) => n(p.brg)),
    valid.map((p) => n(p.src)),
    valid.map((p) => round(p.batt)),
    valid.map((p) => n(p.chg)),
    valid.map((p) => n(p.net)),
    valid.map((p) => n(p.act)),
    valid.map((p) => round(p.actConf)),
    valid.map((p) => json(p.metrics)),
    valid.map((p) => json(p.extra)),
  ];

  const client = await ctx.pool.connect();
  let acceptedTs: number[];
  try {
    await client.query("BEGIN");
    const ins = await client.query<{ ts: number }>(INSERT_SQL, params);
    acceptedTs = ins.rows.map((r) => Math.round(r.ts));
    if (acceptedTs.length > 0) {
      await client.query(STATS_SQL, [trackId, acceptedTs.length, Math.min(...acceptedTs), Math.max(...acceptedTs)]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // Live position through the live filter (past points only), then incremental processing.
  let newest: LivePosition | null = null;
  if (acceptedTs.length > 0) {
    const accepted = new Set(acceptedTs);
    newest = await updateLive(
      ctx,
      trackId,
      valid.filter((p) => accepted.has(p.ts)),
    );
    // The worker re-processes from the earliest new point on its next tick.
    await markDirty(ctx, trackId, Math.min(...acceptedTs));
  }

  return { accepted: acceptedTs.length, duplicates: valid.length - acceptedTs.length, rejected, newest };
}

/**
 * Run the live filter (docs/09-processing.md#live-filter) over newly accepted points. Its state
 * lives next to the live position in live:{trackId}. Returns the new live position, if it moved on.
 */
async function updateLive(ctx: AppContext, trackId: string, points: IngestPoint[]): Promise<LivePosition | null> {
  const [track, stored] = await Promise.all([
    ctx.pool.query<{ processing: ProcessingConfig }>("SELECT processing FROM tracks WHERE id = $1", [trackId]),
    ctx.redis.hget(keys.live(trackId), "filter"),
  ]);
  const cfg = resolveConfig(track.rows[0]?.processing);
  const params = {
    maxAccuracyM: LIVE_DEFAULTS.maxAccuracyM,
    maxSpeedMps: cfg.stages.speed.params.maxSpeedMps,
    assumedAccuracyM: cfg.stages.accuracy.params.assumedAccuracyM,
  };
  let state: LiveState = { last: null, cand: null };
  try {
    if (stored) state = JSON.parse(stored) as LiveState;
  } catch {
    // Corrupt state: start again from these points.
  }
  const before = state.last?.ts;
  for (const p of [...points].sort((a, b) => a.ts - b.ts)) state = liveStep(state, p, params).state;
  await ctx.redis.hset(keys.live(trackId), "filter", JSON.stringify(state));
  const last = state.last;
  if (!last || last.ts === before) return null;
  const src = points.find((p) => p.ts === last.ts);
  const pos: LivePosition = {
    trackId,
    ts: last.ts,
    lat: last.lat,
    lon: last.lon,
    acc: n(src?.acc) ?? last.acc,
    spd: n(src?.spd),
    brg: n(src?.brg),
    batt: round(src?.batt),
  };
  await ctx.live.publishPosition(pos);
  return pos;
}
