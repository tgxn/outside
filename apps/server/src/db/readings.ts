// Writing phone and watch readings (docs/adr/0022-fixes-readings-and-health.md).
import type { DeviceReading } from "@outside/shared";
import type { Pool, PoolClient } from "pg";
import { atMs } from "./sql";

// Idempotent by (track_id, ts). A second write for a moment adds the keys it lacks (the air pressure
// arrives just after its fix) and never changes one that's there. xmax = 0 marks rows that are new.
const INSERT_SQL = `
INSERT INTO device_readings AS r (track_id, ts, data, import_id)
SELECT $1, ${atMs("u.t")}, u.data::jsonb, $4
  FROM unnest($2::bigint[], $3::text[]) AS u(t, data)
ON CONFLICT (track_id, ts) DO UPDATE SET data = EXCLUDED.data || r.data
  WHERE EXCLUDED.data || r.data <> r.data
RETURNING (xmax = 0) AS inserted`;

/** Insert checked readings (checkReading) into a track. `updated`: stored moments that gained a value. */
export async function insertReadings(
  db: Pool | PoolClient,
  trackId: string,
  readings: DeviceReading[],
  importId: string | null = null,
): Promise<{ inserted: number; updated: number }> {
  // One statement can't write the same row twice, so repeats within the batch are merged here.
  const byTs = new Map<number, DeviceReading["data"]>();
  for (const r of readings) byTs.set(r.ts, { ...r.data, ...byTs.get(r.ts) });
  if (byTs.size === 0) return { inserted: 0, updated: 0 };
  const { rows } = await db.query<{ inserted: boolean }>(INSERT_SQL, [
    trackId,
    [...byTs.keys()],
    [...byTs.values()].map((d) => JSON.stringify(d)),
    importId,
  ]);
  const inserted = rows.filter((r) => r.inserted).length;
  return { inserted, updated: rows.length - inserted };
}
