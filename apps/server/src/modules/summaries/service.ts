// Per-day summaries (track_days) of a processed version, for long ranges and the timeline
// (docs/10-timeline-and-playback.md, docs/adr/0009-day-summaries-lod.md). Built from
// processed_points, so spikes are gone and stays are single vertices; simplified in PostGIS.
import { resolveConfig } from "@outside/pipeline";
import type { ProcessingConfig } from "@outside/shared";
import { addDays, dayKey, dayRange } from "@outside/shared";
import type { AppContext } from "../../context";

const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;

/** Simplification tolerances in degrees (≈ 5 m, 30 m, 200 m). */
export const LOD_TOLERANCE = { hi: 0.00005, mid: 0.0003, lo: 0.002 } as const;

/** Days of a chunk [from, to) (day-aligned in the owner's timezone), removed before they're rebuilt. */
const CLEAR_SQL = `DELETE FROM track_days WHERE track_id = $1 AND version_id = $2 AND start_ts < ${TS("$4")} AND end_ts >= ${TS("$3")}`;

/**
 * Rebuild one chunk: insert its days fresh (after CLEAR_SQL, in the same transaction). Lines break
 * at day boundaries and where the segment stage splits moves (a gap over $6 s covering over $7 m).
 */
const BUILD_SQL = `
WITH pts AS (
  SELECT ts, geom, state, (ts AT TIME ZONE $4)::date AS day,
         lag(ts) OVER w AS prev_ts, lag(geom) OVER w AS prev_geom, lag(state) OVER w AS prev_state
    FROM processed_points
   WHERE version_id = $5 AND ts >= ${TS("$2")} AND ts < ${TS("$3")}
  WINDOW w AS (ORDER BY ts)
), stepped AS (
  SELECT *, extract(epoch FROM ts - prev_ts) AS secs,
         CASE WHEN prev_ts IS NULL THEN 0 ELSE ST_DistanceSphere(geom, prev_geom) END AS step
    FROM pts
), marked AS (
  SELECT ts, geom, day, secs, step, state, prev_state,
         (prev_ts IS NULL OR (prev_ts AT TIME ZONE $4)::date <> day OR (secs > $6 AND step > $7)) AS brk
    FROM stepped
), parts AS (
  SELECT *, sum(CASE WHEN brk THEN 1 ELSE 0 END) OVER (ORDER BY ts) AS part FROM marked
), stats AS (
  SELECT day, count(*)::int AS n, min(ts) AS a, max(ts) AS b,
         sum(CASE WHEN brk THEN 0 ELSE step END) AS dist,
         sum(CASE WHEN NOT brk AND state = 'moving' AND prev_state = 'moving' THEN secs ELSE 0 END) AS moving
    FROM parts GROUP BY day
), lines AS (
  SELECT day, part,
         ST_SetSRID(ST_MakeLine(ST_MakePointM(ST_X(geom), ST_Y(geom), extract(epoch FROM ts) * 1000) ORDER BY ts), 4326) AS l
    FROM parts GROUP BY day, part
), fixed AS (
  -- A part with one point becomes a zero-length line, so it still exists.
  SELECT day, part, CASE WHEN ST_NPoints(l) = 1 THEN ST_AddPoint(l, ST_StartPoint(l)) ELSE l END AS l FROM lines
), per_day AS (
  SELECT day,
         ST_Multi(ST_Collect(ST_Simplify(l, ${LOD_TOLERANCE.hi}, true) ORDER BY part)) AS hi,
         ST_Multi(ST_Collect(ST_Simplify(l, ${LOD_TOLERANCE.mid}, true) ORDER BY part)) AS mid,
         ST_Multi(ST_Collect(ST_Simplify(l, ${LOD_TOLERANCE.lo}, true) ORDER BY part)) AS lo,
         ST_Envelope(ST_Collect(l)) AS bbox
    FROM fixed GROUP BY day
), seg_modes AS (
  SELECT (start_ts AT TIME ZONE $4)::date AS day, mode,
         sum(distance_m) AS m, sum(extract(epoch FROM end_ts - start_ts)) AS s
    FROM segments
   WHERE version_id = $5 AND kind = 'move' AND mode IS NOT NULL
     AND start_ts >= ${TS("$2")} AND start_ts < ${TS("$3")}
   GROUP BY 1, 2
)
INSERT INTO track_days (track_id, version_id, day, start_ts, end_ts, point_count, distance_m, moving_s, bbox,
                        line_hi, line_mid, line_lo, modes)
SELECT $1, $5, s.day, s.a, s.b, s.n, s.dist, s.moving,
       CASE WHEN GeometryType(d.bbox) = 'POLYGON' THEN d.bbox ELSE ST_Expand(d.bbox, 0.0001) END,
       d.hi, d.mid, d.lo,
       (SELECT jsonb_object_agg(mode, jsonb_build_object('m', round(m), 's', round(s)))
          FROM seg_modes sm WHERE sm.day = s.day)
  FROM stats s JOIN per_day d USING (day)`;

/**
 * Rebuild a version's days between two times (whole days in the owner's timezone), one month per
 * statement so memory stays small. Without a range: the whole track.
 */
export async function buildTrackDays(
  ctx: AppContext,
  trackId: string,
  versionId: string,
  fromMs?: number,
  toMs?: number,
): Promise<number> {
  const { rows } = await ctx.pool.query<{ tz: string; a: Date | null; b: Date | null; config: ProcessingConfig }>(
    `SELECT u.timezone AS tz, t.first_ts AS a, t.last_ts AS b, v.config
       FROM tracks t JOIN users u ON u.id = t.owner_id JOIN track_versions v ON v.id = $2 AND v.track_id = t.id
      WHERE t.id = $1`,
    [trackId, versionId],
  );
  const t = rows[0];
  if (!t) return 0;
  const gap = resolveConfig(t.config).stages.segment.params;
  const from = fromMs ?? t.a?.getTime();
  const to = toMs ?? t.b?.getTime();
  if (from === undefined || to === undefined) {
    await ctx.pool.query("DELETE FROM track_days WHERE track_id = $1 AND version_id = $2", [trackId, versionId]);
    return 0;
  }
  let day = dayKey(from, t.tz);
  const lastDay = dayKey(to, t.tz);
  let built = 0;
  while (day <= lastDay) {
    const monthEnd = addDays(`${day.slice(0, 7)}-01`, 40).slice(0, 7) + "-01"; // first day of next month
    const end = monthEnd <= lastDay ? monthEnd : addDays(lastDay, 1);
    const chunkFrom = dayRange(day, t.tz).from;
    const chunkTo = dayRange(end, t.tz).from;
    const client = await ctx.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(CLEAR_SQL, [trackId, versionId, chunkFrom, chunkTo]);
      const r = await client.query(BUILD_SQL, [
        trackId,
        chunkFrom,
        chunkTo,
        t.tz,
        versionId,
        gap.gapSplitS,
        gap.gapSplitMinDistM,
      ]);
      await client.query("COMMIT");
      built += r.rowCount ?? 0;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    day = end;
  }
  return built;
}
