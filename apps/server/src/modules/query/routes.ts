import {
  type PointDetail,
  POINTS_MAX_SPAN_MS,
  type PointFlagOut,
  type PointsResponse,
  type RawPointOut,
  type RawPointsResponse,
} from "@outside/shared";
import { Router } from "express";
import type { AppContext } from "../../context";
import { requireUser, userOf } from "../../http/auth";
import { queryInt, queryStr } from "../../lib/body";
import { badRequest, notFound } from "../../lib/errors";
import { isUuid } from "../../lib/ids";
import { requireTrackAccess } from "../tracks/service";

const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;
const MS = (col: string) => `(extract(epoch FROM ${col}) * 1000)::float8`;

const RAW_SQL = `
SELECT ${MS("ts")} AS ts, ST_Y(geom) AS lat, ST_X(geom) AS lon,
       accuracy AS acc, altitude AS alt, speed AS spd, bearing AS brg, source AS src, battery AS batt
  FROM points
 WHERE track_id = $1 AND ts >= ${TS("$2")} AND ts < ${TS("$3")}
 ORDER BY ts`;

const RAW_DETAIL_SQL = `
SELECT ${MS("ts")} AS ts, ST_Y(geom) AS lat, ST_X(geom) AS lon,
       accuracy AS acc, altitude AS alt, speed AS spd, bearing AS brg, source AS src, battery AS batt,
       activity AS act, activity_confidence AS "actConf", ${MS("received_at")} AS "receivedAt", extra
  FROM points
 WHERE track_id = $1 AND ts >= ${TS("$2")} AND ts < ${TS("$3")}
 ORDER BY ts`;

// Altitude, source and battery aren't processed: they come from the raw point at the same time.
const PROCESSED_SQL = `
SELECT ${MS("pp.ts")} AS ts, ST_Y(pp.geom) AS lat, ST_X(pp.geom) AS lon,
       pp.accuracy AS acc, r.altitude AS alt, pp.speed AS spd, pp.bearing AS brg, r.source AS src, r.battery AS batt,
       pp.state
  FROM processed_points pp
  LEFT JOIN points r ON r.track_id = $4 AND r.ts = pp.ts
 WHERE pp.version_id = $1 AND pp.ts >= ${TS("$2")} AND pp.ts < ${TS("$3")}
 ORDER BY pp.ts`;

const FLAGS_SQL = `
SELECT ${MS("ts")} AS ts, stage, flag, detail
  FROM point_flags
 WHERE version_id = $1 AND ts >= ${TS("$2")} AND ts < ${TS("$3")}
 ORDER BY ts`;

const HOUR_MS = 3_600_000;

export function queryRoutes(ctx: AppContext): Router {
  const r = Router();

  /** Everything known about the raw point nearest `ts` (within an hour): the map's point popup. */
  r.get("/points/detail", requireUser, async (req, res) => {
    const trackId = queryStr(req, "track");
    if (!isUuid(trackId)) throw notFound("Track");
    const ts = queryInt(req, "ts", true);
    const { track } = await requireTrackAccess(ctx, userOf(req), trackId, "read");
    const near = await ctx.pool.query<{ ts: string }>(
      `SELECT ts::text FROM points WHERE track_id = $1 AND ts BETWEEN ${TS("$2")} AND ${TS("$3")}
        ORDER BY abs(extract(epoch FROM ts - ${TS("$4")})) LIMIT 1`,
      [trackId, ts - HOUR_MS, ts + HOUR_MS, ts],
    );
    if (!near.rows[0]) throw notFound("Point");
    const at = near.rows[0].ts;
    const versionId = track.activeVersionId;
    const [raw, processed, flags, around, segment] = await Promise.all([
      ctx.pool.query(
        `SELECT ${MS("p.ts")} AS ts, ST_Y(p.geom) AS lat, ST_X(p.geom) AS lon, p.accuracy AS acc, p.altitude AS alt,
                p.vertical_accuracy AS vacc, p.speed AS spd, p.bearing AS brg, p.source AS src, p.battery AS batt,
                p.charging AS chg, p.network AS net, p.activity AS act, p.activity_confidence AS "actConf",
                ${MS("p.received_at")} AS "receivedAt", p.metrics, p.extra,
                i.id AS "importId", i.files AS "importFiles", ${MS("i.created_at")} AS "importAt"
           FROM points p LEFT JOIN imports i ON i.id = p.import_id
          WHERE p.track_id = $1 AND p.ts = $2::timestamptz`,
        [trackId, at],
      ),
      versionId
        ? ctx.pool.query(
            `SELECT ST_Y(pp.geom) AS lat, ST_X(pp.geom) AS lon, pp.speed AS spd, pp.state,
                    ST_Distance(pp.geom::geography, p.geom::geography) AS "shiftM"
               FROM processed_points pp JOIN points p ON p.track_id = $3 AND p.ts = pp.ts
              WHERE pp.version_id = $1 AND pp.ts = $2::timestamptz`,
            [versionId, at, trackId],
          )
        : null,
      versionId
        ? ctx.pool.query("SELECT stage, flag, detail FROM point_flags WHERE version_id = $1 AND ts = $2::timestamptz", [
            versionId,
            at,
          ])
        : null,
      ctx.pool.query<{ side: "prev" | "next"; dtMs: number; distM: number }>(
        `(SELECT 'prev' AS side, ${MS("$2::timestamptz")} - ${MS("q.ts")} AS "dtMs",
                 ST_Distance(q.geom::geography, (SELECT geom FROM points WHERE track_id = $1 AND ts = $2::timestamptz)::geography) AS "distM"
            FROM points q WHERE q.track_id = $1 AND q.ts < $2::timestamptz ORDER BY q.ts DESC LIMIT 1)
         UNION ALL
         (SELECT 'next', ${MS("q.ts")} - ${MS("$2::timestamptz")},
                 ST_Distance(q.geom::geography, (SELECT geom FROM points WHERE track_id = $1 AND ts = $2::timestamptz)::geography)
            FROM points q WHERE q.track_id = $1 AND q.ts > $2::timestamptz ORDER BY q.ts LIMIT 1)`,
        [trackId, at],
      ),
      // Imported visits & trips first (Google Timeline), else the active version's own.
      ctx.pool.query(
        `SELECT s.kind, s.source, ${MS("s.start_ts")} AS "startTs", ${MS("s.end_ts")} AS "endTs", s.mode,
                pl.name AS "placeName", s.distance_m AS "distanceM"
           FROM segments s LEFT JOIN places pl ON pl.id = s.place_id
          WHERE s.track_id = $1 AND s.start_ts <= $2::timestamptz AND s.end_ts >= $2::timestamptz
            AND (s.version_id IS NULL OR s.version_id = $3)
          ORDER BY (s.version_id IS NULL) DESC, s.start_ts DESC LIMIT 1`,
        [trackId, at, versionId],
      ),
    ]);
    const p = raw.rows[0] as Record<string, unknown> & { importFiles: { name: string }[] | null };
    const n = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));
    const side = (k: "prev" | "next") => {
      const row = around.rows.find((r) => r.side === k);
      return row ? { dtMs: Math.round(row.dtMs), distM: Math.round(row.distM * 10) / 10 } : null;
    };
    const seg = segment.rows[0] as PointDetail["segment"] | undefined;
    const proc = processed?.rows[0] as (NonNullable<PointDetail["processed"]> & { shiftM: number }) | undefined;
    const files = p.importFiles;
    const body: PointDetail = {
      trackId,
      ts: n(p.ts)!,
      raw: {
        lat: p.lat as number,
        lon: p.lon as number,
        acc: p.acc as number | null,
        alt: p.alt as number | null,
        vacc: p.vacc as number | null,
        spd: p.spd as number | null,
        brg: p.brg as number | null,
        src: p.src as string | null,
        batt: p.batt as number | null,
        chg: p.chg as boolean | null,
        net: p.net as string | null,
        act: p.act as string | null,
        actConf: p.actConf as number | null,
        receivedAt: n(p.receivedAt)!,
        metrics: p.metrics as Record<string, number> | null,
        extra: p.extra as Record<string, unknown> | null,
      },
      processed: proc ? { ...proc, shiftM: Math.round(proc.shiftM * 10) / 10 } : null,
      flags: (flags?.rows ?? []) as PointDetail["flags"],
      prev: side("prev"),
      next: side("next"),
      segment: seg ? { ...seg, startTs: n(seg.startTs)!, endTs: n(seg.endTs)! } : null,
      import: p.importId
        ? {
            id: p.importId as string,
            label:
              files && files.length > 1
                ? `${files[0]!.name} (+${files.length - 1} more)`
                : (files?.[0]?.name ?? "Import"),
            createdAt: n(p.importAt)!,
          }
        : null,
    };
    res.json(body);
  });

  /**
   * Full-resolution points for short spans (≤ 7 days). The active processed version by default
   * (docs/06-api.md#time-range-queries); `raw=1` for raw points, `version=` for another version.
   * `raw=1&detail=1` adds every raw field plus the version's flags (the processing editor).
   */
  r.get("/points", requireUser, async (req, res) => {
    const trackId = queryStr(req, "track");
    if (!isUuid(trackId)) throw notFound("Track");
    const from = queryInt(req, "from", true);
    const to = queryInt(req, "to", true);
    if (to <= from) throw badRequest("to must be after from");
    if (to - from > POINTS_MAX_SPAN_MS) throw badRequest("Span too long for full-resolution points (max 7 days)");
    const { track } = await requireTrackAccess(ctx, userOf(req), trackId, "read");

    let versionId: string | null = track.activeVersionId;
    const asked = queryStr(req, "version");
    if (asked !== undefined) {
      if (!isUuid(asked)) throw notFound("Version");
      const v = await ctx.pool.query("SELECT 1 FROM track_versions WHERE id = $1 AND track_id = $2", [asked, trackId]);
      if (!v.rowCount) throw notFound("Version");
      versionId = asked;
    }
    // The raw placeholder version has no processed points.
    if (versionId) {
      const v = await ctx.pool.query<{ p: string }>("SELECT pipeline_version AS p FROM track_versions WHERE id = $1", [
        versionId,
      ]);
      if (v.rows[0]?.p === "raw") versionId = null;
    }
    const round = <T extends { ts: number }>(rows: T[]) => {
      for (const p of rows) p.ts = Math.round(p.ts);
      return rows;
    };

    if (queryStr(req, "raw") === "1" && queryStr(req, "detail") === "1") {
      const [points, flags] = await Promise.all([
        ctx.pool.query<RawPointOut>(RAW_DETAIL_SQL, [trackId, from, to]),
        versionId ? ctx.pool.query<PointFlagOut>(FLAGS_SQL, [versionId, from, to]) : null,
      ]);
      for (const p of points.rows) p.receivedAt = Math.round(p.receivedAt);
      const body: RawPointsResponse = {
        trackId,
        raw: true,
        versionId,
        points: round(points.rows),
        flags: round(flags?.rows ?? []),
      };
      res.json(body);
      return;
    }
    if (queryStr(req, "raw") === "1" || !versionId) {
      const { rows } = await ctx.pool.query<PointsResponse["points"][number]>(RAW_SQL, [trackId, from, to]);
      const body: PointsResponse = { trackId, raw: true, versionId: null, points: round(rows) };
      res.json(body);
      return;
    }
    const { rows } = await ctx.pool.query<PointsResponse["points"][number]>(PROCESSED_SQL, [
      versionId,
      from,
      to,
      trackId,
    ]);
    const body: PointsResponse = { trackId, raw: false, versionId, points: round(rows) };
    res.json(body);
  });

  return r;
}
