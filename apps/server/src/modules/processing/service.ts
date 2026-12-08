// Track processing runs (docs/09-processing.md#versions-and-runs). Raw `points` are only read;
// output goes to processed_points, point_flags, pipeline segments and track_days under a
// track_versions row (docs/adr/0006-durable-raw-data-and-versions.md).
import {
  type Override,
  PIPELINE_VERSION,
  type PipelineResult,
  type RawPoint,
  type ResolvedConfig,
  resolveConfig,
  runPipeline,
  STAGE_ORDER,
} from "@outside/pipeline";
import type { ProcessingConfig } from "@outside/shared";
import type pg from "pg";
import type { AppContext } from "../../context";
import { enqueueProcess } from "../../jobs/queues";
import { newId } from "../../lib/ids";
import { keys } from "../../redis";
import { buildTrackDays } from "../summaries/service";

const DAY_MS = 86_400_000;
/** Full runs work through the track in chunks this long… */
const CHUNK_MS = 30 * DAY_MS;
/** …with this much context on each side, so filters and stays see across the boundary. */
const PAD_MS = 6 * 3_600_000;
const LOCK_MS = 120_000;
/** The tick waits this long for a track a full run holds, then tries again next tick. */
const INCREMENTAL_WAIT_MS = 15_000;
const INSERT_BATCH = 10_000;
/** Flags not stored: `smoothed` is information only and would nearly double the rows. */
const UNSTORED_FLAGS = new Set(["smoothed"]);

const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;
const MS = (col: string) => `(extract(epoch FROM ${col}) * 1000)::float8`;

/** The resolved config as stored on a version: every stage and param, so it replays exactly. */
export function configSnapshot(cfg: ResolvedConfig): ProcessingConfig {
  return {
    preset: cfg.preset,
    stages: STAGE_ORDER.map((id) => ({
      id,
      enabled: cfg.stages[id].enabled,
      params: cfg.stages[id].params as unknown as Record<string, unknown>,
    })),
  };
}

// ---- loading ----

const RAW_SQL = `
SELECT ${MS("ts")} AS ts, ST_Y(geom) AS lat, ST_X(geom) AS lon, accuracy AS acc, altitude AS alt,
       speed AS spd, bearing AS brg, source AS src, activity AS act, activity_confidence AS "actConf",
       ${MS("received_at")} AS "receivedAt"
  FROM points
 WHERE track_id = $1 AND ts >= ${TS("$2")} AND ts < ${TS("$3")}
 ORDER BY ts`;

export async function loadRaw(ctx: AppContext, trackId: string, from: number, to: number): Promise<RawPoint[]> {
  const { rows } = await ctx.pool.query<RawPoint & { ts: number }>(RAW_SQL, [trackId, from, to]);
  for (const r of rows) {
    r.ts = Math.round(r.ts);
    if (typeof r.receivedAt === "number") r.receivedAt = Math.round(r.receivedAt);
  }
  return rows;
}

export async function loadOverrides(ctx: AppContext, trackId: string): Promise<Override[]> {
  const { rows } = await ctx.pool.query<Override>(
    `SELECT ${MS("from_ts")} AS "fromTs", ${MS("to_ts")} AS "toTs", action FROM track_overrides WHERE track_id = $1`,
    [trackId],
  );
  return rows.map((r) => ({ ...r, fromTs: Math.round(r.fromTs), toTs: Math.round(r.toTs) }));
}

interface TrackState {
  processing: ProcessingConfig;
  rev: number;
  activeVersionId: string | null;
  activePipeline: string | null;
  activeConfig: ProcessingConfig | null;
  firstTs: number | null;
}

async function loadTrack(ctx: AppContext, trackId: string): Promise<TrackState | null> {
  const { rows } = await ctx.pool.query<TrackState & { firstTs: number | null }>(
    `SELECT t.processing, t.processing_rev AS rev, t.active_version_id AS "activeVersionId",
            v.pipeline_version AS "activePipeline", v.config AS "activeConfig",
            ${MS("t.first_ts")} AS "firstTs"
       FROM tracks t LEFT JOIN track_versions v ON v.id = t.active_version_id
      WHERE t.id = $1`,
    [trackId],
  );
  const t = rows[0];
  if (!t) return null;
  return { ...t, firstTs: t.firstTs === null ? null : Math.round(t.firstTs) };
}

async function firstPointAfter(ctx: AppContext, trackId: string, ts: number): Promise<number | null> {
  const { rows } = await ctx.pool.query<{ ts: number | null }>(
    `SELECT ${MS("min(ts)")} AS ts FROM points WHERE track_id = $1 AND ts > ${TS("$2")}`,
    [trackId, ts],
  );
  return rows[0]?.ts == null ? null : Math.round(rows[0].ts);
}

// ---- writing ----

async function insertBatches<T>(items: T[], fn: (batch: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += INSERT_BATCH) await fn(items.slice(i, i + INSERT_BATCH));
}

/** Write one pipeline result into a version (inside the caller's transaction). */
async function writeResult(c: pg.PoolClient, trackId: string, versionId: string, r: PipelineResult): Promise<void> {
  const segIds = r.segments.map(() => newId());
  if (r.segments.length > 0) {
    await c.query(
      `INSERT INTO segments (id, track_id, version_id, source, kind, start_ts, end_ts, geom, mode,
                             mode_confidence, distance_m, stats)
       SELECT u.id, $1, $2, 'pipeline', u.kind,
              timestamptz 'epoch' + u.a * interval '1 millisecond',
              timestamptz 'epoch' + u.b * interval '1 millisecond',
              CASE WHEN u.lat IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326) END,
              u.mode, u.conf, u.dist, u.stats::jsonb
         FROM unnest($3::uuid[], $4::text[], $5::bigint[], $6::bigint[], $7::float8[], $8::float8[], $9::text[],
                     $10::real[], $11::real[], $12::text[])
              AS u(id, kind, a, b, lat, lon, mode, conf, dist, stats)`,
      [
        trackId,
        versionId,
        segIds,
        r.segments.map((s) => s.kind),
        r.segments.map((s) => s.startTs),
        r.segments.map((s) => s.endTs),
        r.segments.map((s) => s.lat),
        r.segments.map((s) => s.lon),
        r.segments.map((s) => s.mode),
        r.segments.map((s) => s.modeConfidence),
        r.segments.map((s) => s.distanceM),
        r.segments.map((s) =>
          JSON.stringify({
            ...s.stats,
            pointCount: s.pointCount,
            ...(s.radiusM !== null ? { radiusM: s.radiusM } : {}),
          }),
        ),
      ],
    );
  }
  await insertBatches(r.processed, (b) =>
    c.query(
      `INSERT INTO processed_points (version_id, ts, geom, accuracy, speed, bearing, state, segment_id)
       SELECT $1, timestamptz 'epoch' + u.t * interval '1 millisecond', ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326),
              u.acc, u.spd, u.brg, u.state, u.seg
         FROM unnest($2::bigint[], $3::float8[], $4::float8[], $5::real[], $6::real[], $7::real[], $8::text[], $9::uuid[])
              AS u(t, lat, lon, acc, spd, brg, state, seg)
       ON CONFLICT DO NOTHING`,
      [
        versionId,
        b.map((p) => p.ts),
        b.map((p) => p.lat),
        b.map((p) => p.lon),
        b.map((p) => p.acc),
        b.map((p) => p.spd),
        b.map((p) => p.brg),
        b.map((p) => p.state),
        b.map((p) => segIds[p.seg] ?? null),
      ],
    ),
  );
  const flags = r.flags.filter((f) => !UNSTORED_FLAGS.has(f.flag));
  await insertBatches(flags, (b) =>
    c.query(
      `INSERT INTO point_flags (version_id, ts, stage, flag, detail)
       SELECT $1, timestamptz 'epoch' + u.t * interval '1 millisecond', u.stage, u.flag, u.detail::jsonb
         FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[]) AS u(t, stage, flag, detail)
       ON CONFLICT DO NOTHING`,
      [
        versionId,
        b.map((f) => f.ts),
        b.map((f) => f.stage),
        b.map((f) => f.flag),
        b.map((f) => (f.detail ? JSON.stringify(f.detail) : null)),
      ],
    ),
  );
  // Move geometry: the processed line through the move's points.
  const moveIds = segIds.filter((_, i) => r.segments[i]!.kind === "move");
  if (moveIds.length > 0) {
    await c.query(
      `UPDATE segments s SET geom = g.geom
         FROM (SELECT segment_id,
                      CASE WHEN count(*) > 1 THEN ST_MakeLine(geom ORDER BY ts) ELSE (array_agg(geom))[1] END AS geom
                 FROM processed_points WHERE version_id = $1 AND segment_id = ANY($2::uuid[])
                GROUP BY segment_id) g
        WHERE s.id = g.segment_id`,
      [versionId, moveIds],
    );
  }
}

async function tx<T>(ctx: AppContext, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await ctx.pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** Stays → the owner's places: inside a polygon, or within the place's radius of a point. */
async function matchPlaces(ctx: AppContext, versionId: string, fromMs = 0): Promise<void> {
  await ctx.pool.query(
    `UPDATE segments s
        SET place_id = (
          SELECT p.id FROM places p
           WHERE p.owner_id = t.owner_id AND p.deleted_at IS NULL
             AND CASE WHEN GeometryType(p.geom) IN ('POLYGON', 'MULTIPOLYGON') THEN ST_Intersects(p.geom, s.geom)
                      ELSE ST_DWithin(p.geom::geography, s.geom::geography, COALESCE(p.radius_m, 75)) END
           ORDER BY ST_Distance(p.geom::geography, s.geom::geography)
           LIMIT 1)
       FROM tracks t
      WHERE s.version_id = $1 AND s.kind = 'stay' AND s.geom IS NOT NULL AND t.id = s.track_id
        AND s.start_ts >= ${TS("$2")}`,
    [versionId, fromMs],
  );
}

// ---- locking and requests ----

const RELEASE_SQL = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
const REFRESH_SQL = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;

/**
 * One processing run per track at a time, across worker processes. Waits up to `waitMs` for
 * the track, then returns `{ ran: false }`.
 */
async function withTrackLock<T>(
  ctx: AppContext,
  trackId: string,
  waitMs: number,
  fn: () => Promise<T>,
): Promise<{ ran: true; value: T } | { ran: false }> {
  const key = keys.procLock(trackId);
  const token = newId();
  const deadline = Date.now() + waitMs;
  for (;;) {
    if ((await ctx.redis.set(key, token, "PX", LOCK_MS, "NX")) === "OK") break;
    if (Date.now() >= deadline) return { ran: false };
    await new Promise((r) => setTimeout(r, 250));
  }
  const refresh = setInterval(() => {
    void ctx.redis.eval(REFRESH_SQL, 1, key, token, String(LOCK_MS)).catch(() => undefined);
  }, LOCK_MS / 3);
  try {
    return { ran: true, value: await fn() };
  } finally {
    clearInterval(refresh);
    await ctx.redis.eval(RELEASE_SQL, 1, key, token).catch(() => undefined);
  }
}

/** Ask for a full re-run (config saved, import, pipeline upgrade). Several requests collapse. */
export async function requestFullRun(ctx: AppContext, trackId: string): Promise<void> {
  await ctx.redis.incr(keys.procFullReq(trackId));
  await enqueueProcess(ctx.queues, trackId);
}

// ---- full runs ----

type PassResult = { versionId: string } | "restart" | "gone";

/**
 * Full re-run into a new version, then activate it. Re-runs while requests arrived during the
 * run (a newer config, another import), so the newest state always ends up processed.
 */
export async function runFull(ctx: AppContext, trackId: string): Promise<string | null> {
  const out = await withTrackLock(ctx, trackId, Infinity, async () => {
    let versionId: string | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const before = await ctx.redis.get(keys.procFullReq(trackId));
      const r = await fullPass(ctx, trackId);
      if (r === "gone") return null;
      if (r === "restart") continue;
      versionId = r.versionId;
      if ((await ctx.redis.get(keys.procFullReq(trackId))) === before) break;
    }
    return versionId;
  });
  return out.ran ? out.value : null;
}

async function fullPass(ctx: AppContext, trackId: string): Promise<PassResult> {
  const t = await loadTrack(ctx, trackId);
  if (!t) return "gone";
  const cfg = resolveConfig(t.processing);
  const startedAt = new Date();
  const t0 = Date.now();
  const versionId = newId();
  await ctx.pool.query(
    `INSERT INTO track_versions (id, track_id, config, processing_rev, pipeline_version, status)
     VALUES ($1, $2, $3, $4, $5, 'building')`,
    [versionId, trackId, JSON.stringify(configSnapshot(cfg)), t.rev, PIPELINE_VERSION],
  );
  const overrides = await loadOverrides(ctx, trackId);
  const totals = { input: 0, kept: 0, segments: 0, chunks: 0, flags: {} as Record<string, number> };
  let rangeFrom: number | null = null;
  let rangeTo: number | null = null;
  try {
    let from = t.firstTs;
    while (from !== null) {
      const rev = await ctx.pool.query<{ rev: number }>("SELECT processing_rev AS rev FROM tracks WHERE id = $1", [
        trackId,
      ]);
      if (!rev.rows[0]) return "gone";
      if (rev.rows[0].rev !== t.rev) {
        await ctx.pool.query("DELETE FROM track_versions WHERE id = $1", [versionId]);
        return "restart";
      }
      const coreTo = from + CHUNK_MS;
      const raw = await loadRaw(ctx, trackId, from - PAD_MS, coreTo + PAD_MS);
      const r = runPipeline(raw, cfg, overrides, { coreFrom: from, coreTo });
      await tx(ctx, (c) => writeResult(c, trackId, versionId, r));
      totals.chunks++;
      totals.input += r.stats.input;
      totals.kept += r.stats.kept;
      totals.segments += r.segments.length;
      for (const [f, n] of Object.entries(r.stats.flags)) totals.flags[f] = (totals.flags[f] ?? 0) + (n ?? 0);
      if (r.processed.length > 0) {
        rangeFrom ??= r.processed[0]!.ts;
        rangeTo = r.processed[r.processed.length - 1]!.ts;
      }
      ctx.log.debug({ trackId, versionId, from, points: raw.length }, "processing chunk done");
      from = r.nextFrom ?? (await firstPointAfter(ctx, trackId, coreTo));
    }
    await buildTrackDays(ctx, trackId, versionId);
    await matchPlaces(ctx, versionId);
    await tx(ctx, async (c) => {
      await c.query(
        `UPDATE track_versions SET status = 'ready', finished_at = now(), range_from = ${TS("$2")},
                range_to = ${TS("$3")}, stats = $4 WHERE id = $1`,
        [versionId, rangeFrom, rangeTo, JSON.stringify({ ...totals, ms: Date.now() - t0 })],
      );
      await c.query(
        "UPDATE track_versions SET status = 'superseded' WHERE track_id = $1 AND id <> $2 AND status = 'ready'",
        [trackId, versionId],
      );
      await c.query("UPDATE tracks SET active_version_id = $2 WHERE id = $1", [trackId, versionId]);
    });
  } catch (err) {
    await ctx.pool
      .query("UPDATE track_versions SET status = 'failed', finished_at = now() WHERE id = $1", [versionId])
      .catch(() => undefined);
    throw err;
  }
  await pruneVersions(ctx, trackId);
  // Points that arrived while this ran went to the old version: catch the new one up.
  const late = await ctx.pool.query<{ ts: number | null }>(
    `SELECT ${MS("min(ts)")} AS ts FROM points WHERE track_id = $1 AND received_at >= $2`,
    [trackId, startedAt],
  );
  if (late.rows[0]?.ts != null) await markDirty(ctx, trackId, Math.round(late.rows[0].ts));
  await ctx.live.publishVersion({ trackId, versionId, status: "ready" });
  ctx.log.info({ trackId, versionId, ...totals, ms: Date.now() - t0 }, "track processed");
  return { versionId };
}

/** Keep the active version plus the newest `KEEP_VERSIONS` others (for rollback); drop the rest and failures. */
export async function pruneVersions(ctx: AppContext, trackId: string): Promise<void> {
  await ctx.pool.query(
    `DELETE FROM track_versions v
      WHERE v.track_id = $1 AND v.status <> 'building'
        AND v.id <> COALESCE((SELECT active_version_id FROM tracks WHERE id = $1), '00000000-0000-0000-0000-000000000000')
        AND v.id NOT IN (SELECT id FROM track_versions
                          WHERE track_id = $1 AND status = 'superseded'
                          ORDER BY created_at DESC LIMIT $2)`,
    [trackId, ctx.config.keepVersions],
  );
}

/** Roll back (or forward) to a kept version. */
export async function activateVersion(ctx: AppContext, trackId: string, versionId: string): Promise<boolean> {
  const ok = await tx(ctx, async (c) => {
    const { rowCount } = await c.query(
      "UPDATE track_versions SET status = 'ready' WHERE id = $1 AND track_id = $2 AND status IN ('ready', 'superseded')",
      [versionId, trackId],
    );
    if (!rowCount) return false;
    await c.query(
      "UPDATE track_versions SET status = 'superseded' WHERE track_id = $1 AND id <> $2 AND status = 'ready'",
      [trackId, versionId],
    );
    await c.query("UPDATE tracks SET active_version_id = $2 WHERE id = $1", [trackId, versionId]);
    return true;
  });
  if (ok) await ctx.live.publishVersion({ trackId, versionId, status: "ready" });
  return ok;
}

// ---- incremental runs ----

/**
 * Re-process the active version from `fromTs` (minus context) to the end of the track, in one
 * transaction. Without a processed active version, does a full run instead.
 */
export async function runIncremental(ctx: AppContext, trackId: string, fromTs: number): Promise<"done" | "busy"> {
  const out = await withTrackLock(ctx, trackId, INCREMENTAL_WAIT_MS, async () => {
    const t = await loadTrack(ctx, trackId);
    if (!t) return;
    if (!t.activeVersionId || !t.activeConfig || t.activePipeline === "raw") {
      // No processed version yet (new track, or the raw placeholder): process it all now.
      await fullPass(ctx, trackId);
      return;
    }
    const versionId = t.activeVersionId;
    const cfg = resolveConfig(t.activeConfig);
    // Start at the beginning of the segment containing (fromTs − context), so it's re-detected whole.
    const w = fromTs - PAD_MS;
    const seg = await ctx.pool.query<{ ts: number }>(
      `SELECT ${MS("start_ts")} AS ts FROM segments
        WHERE version_id = $1 AND source = 'pipeline' AND start_ts <= ${TS("$2")}
        ORDER BY start_ts DESC LIMIT 1`,
      [versionId, w],
    );
    const coreFrom = seg.rows[0] ? Math.round(seg.rows[0].ts) : w;
    const overrides = await loadOverrides(ctx, trackId);
    await tx(ctx, async (c) => {
      await c.query(`DELETE FROM processed_points WHERE version_id = $1 AND ts >= ${TS("$2")}`, [versionId, coreFrom]);
      await c.query(`DELETE FROM point_flags WHERE version_id = $1 AND ts >= ${TS("$2")}`, [versionId, coreFrom]);
      await c.query(`DELETE FROM segments WHERE version_id = $1 AND source = 'pipeline' AND start_ts >= ${TS("$2")}`, [
        versionId,
        coreFrom,
      ]);
      let from: number | null = coreFrom;
      while (from !== null) {
        const coreTo: number = from + CHUNK_MS;
        const raw = await loadRaw(ctx, trackId, from - PAD_MS, coreTo + PAD_MS);
        const r = runPipeline(raw, cfg, overrides, { coreFrom: from, coreTo });
        await writeResult(c, trackId, versionId, r);
        from = r.nextFrom ?? (await firstPointAfter(ctx, trackId, coreTo));
      }
      await c.query(
        `UPDATE track_versions SET range_to = (SELECT max(ts) FROM processed_points WHERE version_id = $1)
          WHERE id = $1`,
        [versionId],
      );
    });
    await buildTrackDays(ctx, trackId, versionId, coreFrom);
    await matchPlaces(ctx, versionId, coreFrom);
    await ctx.live.publishVersion({ trackId, versionId, status: "updated" });
  });
  return out.ran ? "done" : "busy";
}

// ---- the dirty tick (live ingest) ----

const MARK_SQL = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if (not cur) or tonumber(ARGV[2]) < tonumber(cur) then redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]) end
return 1`;

/** Live ingest: remember the earliest new point per track; the worker re-processes from there. */
export async function markDirty(ctx: AppContext, trackId: string, earliestTs: number): Promise<void> {
  await ctx.redis.eval(MARK_SQL, 1, keys.summaryDirty, trackId, String(earliestTs));
}

/** Worker tick: incremental runs for tracks live ingest touched since the last tick. */
export async function processDirty(ctx: AppContext): Promise<void> {
  const proc = `${keys.summaryDirty}:processing`;
  const renamed = await ctx.redis.renamenx(keys.summaryDirty, proc).catch(() => 0);
  if (!renamed) return;
  const dirty = await ctx.redis.hgetall(proc);
  await ctx.redis.del(proc);
  for (const [trackId, ts] of Object.entries(dirty)) {
    try {
      // A full run holds the track: try again next tick.
      if ((await runIncremental(ctx, trackId, Number(ts))) === "busy") await markDirty(ctx, trackId, Number(ts));
    } catch (err) {
      ctx.log.warn({ err, trackId }, "incremental processing failed");
    }
  }
}

/** Day boundaries follow the owner's timezone, so changing it re-runs every track of theirs that has points. */
export async function requestOwnerRuns(ctx: AppContext, ownerId: string): Promise<number> {
  const { rows } = await ctx.pool.query<{ id: string }>(
    "SELECT id FROM tracks WHERE owner_id = $1 AND point_count > 0",
    [ownerId],
  );
  for (const r of rows) await requestFullRun(ctx, r.id);
  return rows.length;
}

/** Worker start: tracks never processed, or processed by an older pipeline, get a full run. */
export async function queueOutdated(ctx: AppContext): Promise<number> {
  const { rows } = await ctx.pool.query<{ id: string }>(
    `SELECT t.id FROM tracks t LEFT JOIN track_versions v ON v.id = t.active_version_id
      WHERE t.point_count > 0 AND (v.id IS NULL OR v.pipeline_version <> $1)
      ORDER BY t.point_count`,
    [PIPELINE_VERSION],
  );
  for (const r of rows) await requestFullRun(ctx, r.id);
  return rows.length;
}
