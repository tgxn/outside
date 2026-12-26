// GET /tracks/:id/export: the whole track as one JSON file (TrackExportFile), for moving it to
// another Outside server, where the `outside-track` importer reads it back
// (docs/adr/0020-track-export-format.md).
//
// The file is written from one read-only snapshot, so it is consistent even while the phone keeps
// uploading, and streamed through cursors, so memory stays flat for a track of any size. Members come
// in a fixed order (header, overrides, activities, segments, health, readings, points) so readers can stream it too.
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import {
  TRACK_EXPORT_FORMAT,
  trackExportOriginId,
  type DeviceReading,
  type HealthRecordData,
  type IngestPoint,
  type TrackExportActivity,
  type TrackExportFile,
  type TrackExportOverride,
  type TrackExportPlace,
  type TrackExportSegment,
  type TrackExportTrack,
} from "@outside/shared";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import type { AppContext } from "../../context";
import type { TrackRow } from "../../db/schema";
import { msOf } from "../../db/sql";

const FETCH = 5000;

/** Rows of one query through a cursor, a batch at a time. */
async function* cursorRows<T>(client: PoolClient, name: string, sql: string, params: unknown[]): AsyncGenerator<T[]> {
  await client.query(`DECLARE ${name} NO SCROLL CURSOR FOR ${sql}`, params);
  for (;;) {
    const { rows } = await client.query<T & object>(`FETCH ${FETCH} FROM ${name}`);
    if (rows.length === 0) break;
    yield rows;
  }
  await client.query(`CLOSE ${name}`);
}

interface PointRow {
  ts: number;
  lat: number;
  lon: number;
  accuracy: number | null;
  altitude: number | null;
  vertical_accuracy: number | null;
  speed: number | null;
  bearing: number | null;
  source: IngestPoint["src"] | null;
  activity: string | null;
  activity_confidence: number | null;
  extra: Record<string, unknown> | null;
}

/** A raw point in the ingest shape; absent fields are left out rather than written as null. */
function toPoint(r: PointRow): IngestPoint {
  const p: IngestPoint = { ts: r.ts, lat: r.lat, lon: r.lon };
  if (r.accuracy !== null) p.acc = r.accuracy;
  if (r.altitude !== null) p.alt = r.altitude;
  if (r.vertical_accuracy !== null) p.vacc = r.vertical_accuracy;
  if (r.speed !== null) p.spd = r.speed;
  if (r.bearing !== null) p.brg = r.bearing;
  if (r.source !== null) p.src = r.source;
  if (r.activity !== null) p.act = r.activity;
  if (r.activity_confidence !== null) p.actConf = r.activity_confidence;
  if (r.extra !== null) p.extra = r.extra;
  return p;
}

type SegmentRow = Omit<TrackExportSegment, "place"> & { place: TrackExportPlace; hasPlace: boolean };

const SEGMENTS = `
SELECT s.source, s.kind, ${msOf("s.start_ts")} AS "startTs", ${msOf("s.end_ts")} AS "endTs",
       ST_AsGeoJSON(s.geom)::json AS geom, s.mode, s.mode_confidence AS "modeConfidence",
       s.distance_m AS "distanceM", s.stats, p.id IS NOT NULL AS "hasPlace",
       json_build_object(
         'name', p.name, 'notes', p.notes,
         'lat', ST_Y(ST_PointOnSurface(p.geom)), 'lon', ST_X(ST_PointOnSurface(p.geom)),
         'radiusM', p.radius_m, 'source', p.source, 'externalIds', p.external_ids, 'details', p.details,
         'sourceTs', ${msOf("p.source_ts")}, 'style', p.style) AS place
  FROM segments s
  LEFT JOIN places p ON p.id = s.place_id AND p.deleted_at IS NULL
 WHERE s.track_id = $1 AND s.version_id IS NULL AND s.source <> 'pipeline'
 ORDER BY s.start_ts, s.kind`;

const ACTIVITIES = `
SELECT external_id AS "externalId", name, sport, ${msOf("start_ts")} AS "startTs", ${msOf("end_ts")} AS "endTs",
       distance_m AS "distanceM", duration_s AS "durationS", moving_s AS "movingS",
       elevation_gain_m AS "elevationGainM", stats, source_file AS "sourceFile"
  FROM activities WHERE track_id = $1 ORDER BY start_ts, id`;

const POINTS = `
SELECT ${msOf("ts")} AS ts, ST_Y(geom) AS lat, ST_X(geom) AS lon, accuracy, altitude, vertical_accuracy, speed,
       bearing, source, activity, activity_confidence, extra
  FROM points WHERE track_id = $1 ORDER BY ts`;

const READINGS = `SELECT ${msOf("ts")} AS ts, data FROM device_readings WHERE track_id = $1 ORDER BY ts`;

// Health data is the owner's, not the track's: only what this track's workouts brought goes along, and what
// its points once carried outside any workout (kept by day under the track's id, or the id it was exported as).
const HEALTH = `
SELECT metric, external_id AS "externalId", origin, ${msOf("start_ts")} AS "startTs", ${msOf("end_ts")} AS "endTs",
       value, offsets_ms AS "offsetsMs", "values"
  FROM health_records
 WHERE user_id = $2 AND source = 'import'
   AND (external_id IN (SELECT external_id FROM activities WHERE track_id = $1)
        OR external_id LIKE 'track:' || $1::text || ':%' OR external_id LIKE 'track:' || $3::text || ':%')
 ORDER BY start_ts, metric, external_id`;

/** `"key": [` + one item per line + `]`, a batch at a time. */
async function* array<T>(key: string, batches: AsyncIterable<T[]>, last = false): AsyncGenerator<string> {
  yield `  "${key}": [`;
  let first = true;
  for await (const batch of batches) {
    if (batch.length === 0) continue;
    yield (first ? "\n    " : ",\n    ") + batch.map((x) => JSON.stringify(x)).join(",\n    ");
    first = false;
  }
  yield `${first ? "" : "\n  "}]${last ? "\n" : ",\n"}`;
}

async function* mapBatches<R, T>(src: AsyncIterable<R[]>, fn: (r: R) => T): AsyncGenerator<T[]> {
  for await (const rows of src) yield rows.map(fn);
}

/** The export file, as text chunks. Holds one pool connection (in a read-only snapshot) until done. */
export async function* trackExportChunks(ctx: AppContext, track: TrackRow): AsyncGenerator<string> {
  const client = await ctx.pool.connect();
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    open = true;
    const origins = await client.query<{ k: string }>(
      "SELECT origin_key AS k FROM track_origins WHERE track_id = $1 ORDER BY origin_key",
      [track.id],
    );
    const overrides = await client.query<TrackExportOverride>(
      `SELECT ${msOf("from_ts")} AS "fromTs", ${msOf("to_ts")} AS "toTs", action, note
         FROM track_overrides WHERE track_id = $1 ORDER BY from_ts, id`,
      [track.id],
    );
    const header: Omit<
      TrackExportFile,
      "track" | "overrides" | "activities" | "segments" | "health" | "readings" | "points"
    > = {
      format: TRACK_EXPORT_FORMAT,
      version: 1,
      exportedAt: Date.now(),
      generator: `outside ${ctx.config.version}`,
    };
    const meta: TrackExportTrack = {
      id: track.id,
      name: track.name,
      sourceType: track.sourceType,
      color: track.color,
      icon: track.icon,
      originKey: track.originKey,
      origins: origins.rows.map((r) => r.k),
      processing: track.processing,
      haPublish: track.haPublish,
      pointCount: track.pointCount,
      firstTs: track.firstTs?.getTime() ?? null,
      lastTs: track.lastTs?.getTime() ?? null,
      createdAt: track.createdAt.getTime(),
    };
    yield (
      "{\n" +
      Object.entries(header)
        .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`)
        .join("")
    );
    yield `  "track": ${JSON.stringify(meta)},\n`;
    yield* array(
      "overrides",
      (async function* () {
        yield overrides.rows;
      })(),
    );
    yield* array("activities", cursorRows<TrackExportActivity>(client, "export_activities", ACTIVITIES, [track.id]));
    yield* array(
      "segments",
      mapBatches(
        cursorRows<SegmentRow>(client, "export_segments", SEGMENTS, [track.id]),
        ({ hasPlace, place, ...s }): TrackExportSegment => ({
          ...s,
          place: hasPlace ? place : null,
        }),
      ),
    );
    const exportedAs = track.originKey ? trackExportOriginId(track.originKey) : null;
    const healthArgs = [track.id, track.ownerId, exportedAs];
    yield* array("health", cursorRows<HealthRecordData>(client, "export_health", HEALTH, healthArgs));
    yield* array("readings", cursorRows<DeviceReading>(client, "export_readings", READINGS, [track.id]));
    yield* array(
      "points",
      mapBatches(cursorRows<PointRow>(client, "export_points", POINTS, [track.id]), toPoint),
      true,
    );
    yield "}\n";
    await client.query("COMMIT");
    open = false;
  } finally {
    if (open) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

/** File name for a download: `outside-track-<name>-<YYYY-MM-DD>.json`. */
export function exportFileName(track: TrackRow, now = new Date()): string {
  const slug =
    track.name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "track";
  return `outside-track-${slug}-${now.toISOString().slice(0, 10)}.json`;
}

/**
 * Send the export as a download. Compressed on the wire when the client accepts gzip (the browser
 * still saves plain JSON). A failure part-way aborts the response, so the client never keeps a file
 * that merely looks complete; a truncated file also fails to parse on import.
 */
export async function sendTrackExport(ctx: AppContext, track: TrackRow, req: Request, res: Response): Promise<void> {
  res.attachment(exportFileName(track));
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Accept-Encoding");
  const gzip = req.acceptsEncodings("gzip", "identity") === "gzip";
  if (gzip) res.setHeader("Content-Encoding", "gzip");
  const body = Readable.from(trackExportChunks(ctx, track));
  try {
    await (gzip ? pipeline(body, createGzip(), res) : pipeline(body, res));
  } catch (err) {
    const aborted = (err as { code?: string }).code === "ERR_STREAM_PREMATURE_CLOSE";
    if (aborted) req.log.info({ trackId: track.id }, "track export aborted by the client");
    else req.log.error({ err, trackId: track.id }, "track export failed");
    res.destroy();
  }
}
