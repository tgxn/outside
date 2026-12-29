// Writing raw points: one statement for live ingest and imports alike (docs/04-data-model.md).
import type { DeviceReading, IngestPoint, ReadingData } from "@outside/shared";
import type { Pool, PoolClient } from "pg";
import { insertReadings } from "./readings";
import { atMs, msOf } from "./sql";

// Unnest the columns, insert, skip existing (track_id, ts): ingest is idempotent. ts is built from
// integer ms (exact, no float rounding). RETURNING gives the times of the points that went in.
const INSERT_SQL = `
INSERT INTO points (track_id, ts, geom, accuracy, altitude, vertical_accuracy, speed, bearing,
                    source, activity, activity_confidence, extra, import_id)
SELECT $1,
       ${atMs("u.t")},
       ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326),
       u.acc, u.alt, u.vacc, u.spd, u.brg, u.src, u.act, u.act_conf, u.extra::jsonb, $14
FROM unnest($2::bigint[], $3::float8[], $4::float8[], $5::real[], $6::real[], $7::real[], $8::real[], $9::real[],
            $10::text[], $11::text[], $12::smallint[], $13::text[])
     AS u(t, lat, lon, acc, alt, vacc, spd, brg, src, act, act_conf, extra)
ON CONFLICT (track_id, ts) DO NOTHING
RETURNING ${msOf("ts")} AS ts`;

const n = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
/** A missing value is SQL NULL, never JSON null. */
const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
const round = (v: number | undefined): number | null => (v === undefined ? null : Math.round(v));

/** What a fix says about the phone rather than the position, as a reading at the fix's time. */
function readingOf(p: IngestPoint): DeviceReading | null {
  const data: ReadingData = { ...p.metrics };
  if (p.batt !== undefined) data.batt = Math.round(p.batt);
  if (p.chg !== undefined) data.chg = p.chg;
  if (p.net !== undefined) data.net = p.net;
  return Object.keys(data).length > 0 ? { ts: p.ts, data } : null;
}

/**
 * Insert checked points (checkIngestPoint) into a track, and the readings taken with them; returns the
 * times (ms) of the points that were new. Readings go in for repeated points too, so sending a batch
 * again completes one that was cut short.
 */
export async function insertPoints(
  db: Pool | PoolClient,
  trackId: string,
  points: IngestPoint[],
  importId: string | null = null,
): Promise<number[]> {
  if (points.length === 0) return [];
  const { rows } = await db.query<{ ts: number }>(INSERT_SQL, [
    trackId,
    points.map((p) => p.ts),
    points.map((p) => p.lat),
    points.map((p) => p.lon),
    points.map((p) => n(p.acc)),
    points.map((p) => n(p.alt)),
    points.map((p) => n(p.vacc)),
    points.map((p) => n(p.spd)),
    points.map((p) => n(p.brg)),
    points.map((p) => n(p.src)),
    points.map((p) => n(p.act)),
    points.map((p) => round(p.actConf)),
    points.map((p) => json(p.extra)),
    importId,
  ]);
  await insertReadings(
    db,
    trackId,
    points.map(readingOf).filter((r) => r !== null),
    importId,
  );
  return rows.map((r) => Math.round(r.ts));
}
