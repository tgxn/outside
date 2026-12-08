// Writing raw points: one statement for live ingest and imports alike (docs/04-data-model.md).
import type { IngestPoint } from "@outside/shared";
import type { Pool, PoolClient } from "pg";

// Unnest the columns, insert, skip existing (track_id, ts): ingest is idempotent. ts is built from
// integer ms (exact, no float rounding). RETURNING gives the times of the points that went in.
const INSERT_SQL = `
INSERT INTO points (track_id, ts, geom, accuracy, altitude, vertical_accuracy, speed, bearing,
                    source, battery, charging, network, activity, activity_confidence, metrics, extra, import_id)
SELECT $1,
       timestamptz 'epoch' + u.t * interval '1 millisecond',
       ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326),
       u.acc, u.alt, u.vacc, u.spd, u.brg, u.src, u.batt, u.chg, u.net, u.act, u.act_conf,
       u.metrics::jsonb, u.extra::jsonb, $18
FROM unnest($2::bigint[], $3::float8[], $4::float8[], $5::real[], $6::real[], $7::real[], $8::real[], $9::real[],
            $10::text[], $11::smallint[], $12::boolean[], $13::text[], $14::text[], $15::smallint[],
            $16::text[], $17::text[])
     AS u(t, lat, lon, acc, alt, vacc, spd, brg, src, batt, chg, net, act, act_conf, metrics, extra)
ON CONFLICT (track_id, ts) DO NOTHING
RETURNING (extract(epoch FROM ts) * 1000)::float8 AS ts`;

const n = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
/** A missing value is SQL NULL, never JSON null. */
const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
const round = (v: number | undefined): number | null => (v === undefined ? null : Math.round(v));

/** Insert checked points (checkIngestPoint) into a track; returns the times (ms) of those that were new. */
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
    points.map((p) => round(p.batt)),
    points.map((p) => n(p.chg)),
    points.map((p) => n(p.net)),
    points.map((p) => n(p.act)),
    points.map((p) => round(p.actConf)),
    points.map((p) => json(p.metrics)),
    points.map((p) => json(p.extra)),
    importId,
  ]);
  return rows.map((r) => Math.round(r.ts));
}
