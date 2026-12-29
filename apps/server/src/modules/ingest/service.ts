import type { IngestPoint, IngestResult, LivePosition } from "@outside/shared";
import { checkIngestPoint } from "@outside/shared/validators";
import type { AppContext } from "../../context";
import { insertPoints } from "../../db/points";
import { LIVE_DEFAULTS, liveStep, type LiveState, resolveConfig } from "@outside/pipeline";
import type { ProcessingConfig } from "@outside/shared";
import { keys } from "../../redis";
import { markDirty } from "../processing/service";
import { atMs, inTx } from "../../db/sql";

const STATS_SQL = `
UPDATE tracks
   SET point_count = point_count + $2,
       first_ts = LEAST(first_ts, ${atMs("$3")}),
       last_ts = GREATEST(last_ts, ${atMs("$4")}),
       updated_at = now()
 WHERE id = $1`;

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

  const acceptedTs = await inTx(ctx, async (c) => {
    const inserted = await insertPoints(c, trackId, valid);
    if (inserted.length > 0) {
      await c.query(STATS_SQL, [trackId, inserted.length, Math.min(...inserted), Math.max(...inserted)]);
    }
    return inserted;
  });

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
    maxFlightSpeedMps: cfg.stages.speed.params.maxFlightSpeedMps,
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
    acc: src?.acc ?? last.acc,
    spd: src?.spd ?? null,
    brg: src?.brg ?? null,
    batt: src?.batt === undefined ? null : Math.round(src.batt),
  };
  await ctx.live.publishPosition(pos);
  return pos;
}
