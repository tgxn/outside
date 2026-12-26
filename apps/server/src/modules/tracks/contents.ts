// What a track holds (GET /tracks/:id/contents): enough to tell what a track is for, and whether
// to keep it (docs/adr/0016-tracks-hold-points.md). Read-only aggregates; the largest track
// (1.75M points) answers in about 200 ms.
import type { TrackContents } from "@outside/shared";
import type { AppContext } from "../../context";
import type { TrackRow } from "../../db/schema";
import { msOf } from "../../db/sql";

/** Imported visits and trips, plus the active version's own (older versions' are hidden). */
const SEGMENTS_OF = `track_id = $1 AND (source <> 'pipeline' OR version_id = $2)`;

export async function trackContents(ctx: AppContext, track: TrackRow, timezone: string): Promise<TrackContents> {
  const versionId = track.activeVersionId;
  const q = <T extends object>(sql: string, params: unknown[]) => ctx.pool.query<T>(sql, params).then((r) => r.rows);

  const [version, processed, segments, places, activities, readings, years, pointImports, segmentImports] =
    await Promise.all([
      versionId
        ? q<{ id: string; status: string; pipelineVersion: string; createdAt: number }>(
            `SELECT id, status, pipeline_version AS "pipelineVersion", ${msOf("created_at")} AS "createdAt"
             FROM track_versions WHERE id = $1`,
            [versionId],
          )
        : [],
      versionId
        ? q<{ n: number }>("SELECT count(*)::int AS n FROM processed_points WHERE version_id = $1", [versionId])
        : [],
      q<{ source: TrackContents["segments"][number]["source"]; kind: "stay" | "move"; count: number }>(
        `SELECT source, kind, count(*)::int AS count FROM segments WHERE ${SEGMENTS_OF} GROUP BY 1, 2 ORDER BY 1, 2`,
        [track.id, versionId],
      ),
      q<{ n: number }>(
        `SELECT count(DISTINCT place_id)::int AS n FROM segments WHERE ${SEGMENTS_OF} AND kind = 'stay'`,
        [track.id, versionId],
      ),
      q<{ n: number }>("SELECT count(*)::int AS n FROM activities WHERE track_id = $1", [track.id]),
      q<{ n: number }>("SELECT count(*)::int AS n FROM device_readings WHERE track_id = $1", [track.id]),
      // Day summaries when the track has a processed version; raw points otherwise.
      versionId
        ? q<TrackContents["years"][number]>(
            `SELECT extract(year FROM day)::int AS year, count(*)::int AS days, sum(point_count)::int AS points,
                  round(sum(distance_m))::float8 AS "distanceM"
             FROM track_days WHERE track_id = $1 AND version_id = $2 GROUP BY 1 ORDER BY 1`,
            [track.id, versionId],
          )
        : q<TrackContents["years"][number]>(
            `SELECT extract(year FROM d)::int AS year, count(*)::int AS days, sum(n)::int AS points, NULL::float8 AS "distanceM"
             FROM (SELECT (ts AT TIME ZONE $2)::date AS d, count(*) AS n FROM points WHERE track_id = $1 GROUP BY 1) x
            GROUP BY 1 ORDER BY 1`,
            [track.id, timezone],
          ),
      q<{ importId: string | null; n: number }>(
        `SELECT import_id AS "importId", count(*)::int AS n FROM points WHERE track_id = $1 GROUP BY 1`,
        [track.id],
      ),
      q<{ importId: string; n: number }>(
        `SELECT import_id AS "importId", count(*)::int AS n FROM segments
        WHERE track_id = $1 AND import_id IS NOT NULL GROUP BY 1`,
        [track.id],
      ),
    ]);

  const importIds = [
    ...new Set([...pointImports.map((r) => r.importId), ...segmentImports.map((r) => r.importId)].filter(Boolean)),
  ] as string[];
  const importRows = importIds.length
    ? await q<{ id: string; files: { name: string }[]; createdAt: number }>(
        `SELECT id, files, ${msOf("created_at")} AS "createdAt" FROM imports WHERE id = ANY($1::uuid[])`,
        [importIds],
      )
    : [];
  const pointsBy = new Map(pointImports.map((r) => [r.importId, r.n]));
  const segmentsBy = new Map(segmentImports.map((r) => [r.importId, r.n]));

  return {
    trackId: track.id,
    points: {
      raw: track.pointCount,
      processed: processed[0]?.n ?? null,
      firstTs: track.firstTs?.getTime() ?? null,
      lastTs: track.lastTs?.getTime() ?? null,
    },
    version: version[0] ? { ...version[0], createdAt: Math.round(version[0].createdAt) } : null,
    segments,
    placesVisited: places[0]?.n ?? 0,
    activities: activities[0]?.n ?? 0,
    readings: readings[0]?.n ?? 0,
    years,
    imports: importRows
      .map((i) => ({
        id: i.id,
        label:
          i.files.length > 1 ? `${i.files[0]!.name} (+${i.files.length - 1} more)` : (i.files[0]?.name ?? "Import"),
        createdAt: Math.round(i.createdAt),
        points: pointsBy.get(i.id) ?? 0,
        segments: segmentsBy.get(i.id) ?? 0,
      }))
      .sort((a, b) => b.createdAt - a.createdAt),
    livePoints: pointsBy.get(null) ?? 0,
  };
}
