// Writing health records (docs/adr/0022-fixes-readings-and-health.md).
import type { HealthSource, IngestHealthRecord } from "@outside/shared";
import type { Pool, PoolClient } from "pg";
import { newId } from "../lib/ids";
import { atMs } from "./sql";

// Idempotent by the source's record id: a repeat does nothing, and a record the source has edited since
// (a newer modified_at) replaces the stored one. Series travel as array literals, since unnest can't
// split an array of arrays. xmax = 0 marks rows that are new.
const UPSERT_SQL = `
INSERT INTO health_records AS h (id, user_id, device_id, import_id, metric, source, origin, external_id,
                                 start_ts, end_ts, value, offsets_ms, "values", modified_at)
SELECT u.id, $1, $2, $3, u.metric, $4, u.origin, u.external_id, ${atMs("u.a")}, ${atMs("u.b")},
       u.value, u.offsets::int[], u.vals::real[], ${atMs("u.modified")}
  FROM unnest($5::uuid[], $6::text[], $7::text[], $8::text[], $9::bigint[], $10::bigint[], $11::real[],
              $12::text[], $13::text[], $14::bigint[])
       AS u(id, metric, origin, external_id, a, b, value, offsets, vals, modified)
ON CONFLICT (user_id, metric, source, external_id) DO UPDATE
   SET device_id = EXCLUDED.device_id, origin = EXCLUDED.origin, start_ts = EXCLUDED.start_ts,
       end_ts = EXCLUDED.end_ts, value = EXCLUDED.value, offsets_ms = EXCLUDED.offsets_ms,
       "values" = EXCLUDED."values", modified_at = EXCLUDED.modified_at, received_at = now()
 WHERE EXCLUDED.modified_at > COALESCE(h.modified_at, '-infinity')
RETURNING (xmax = 0) AS inserted`;

const pgArray = (v: number[] | null | undefined): string | null => (v ? `{${v.join(",")}}` : null);

/** Insert or update checked records (checkHealthRecord) for a user. */
export async function upsertHealth(
  db: Pool | PoolClient,
  who: { userId: string; source: HealthSource; deviceId?: string | null; importId?: string | null },
  records: IngestHealthRecord[],
): Promise<{ inserted: number; updated: number }> {
  // One statement can't write the same row twice: of repeats within the batch, the newest edit counts.
  const byKey = new Map<string, IngestHealthRecord>();
  for (const r of records) {
    const key = `${r.metric}|${r.externalId}`;
    const seen = byKey.get(key);
    if (!seen || (r.modifiedAt ?? 0) > (seen.modifiedAt ?? 0)) byKey.set(key, r);
  }
  const rs = [...byKey.values()];
  if (rs.length === 0) return { inserted: 0, updated: 0 };
  const { rows } = await db.query<{ inserted: boolean }>(UPSERT_SQL, [
    who.userId,
    who.deviceId ?? null,
    who.importId ?? null,
    who.source,
    rs.map(() => newId()),
    rs.map((r) => r.metric),
    rs.map((r) => r.origin ?? null),
    rs.map((r) => r.externalId),
    rs.map((r) => r.startTs),
    rs.map((r) => r.endTs),
    rs.map((r) => r.value ?? null),
    rs.map((r) => pgArray(r.offsetsMs)),
    rs.map((r) => pgArray(r.values)),
    rs.map((r) => r.modifiedAt ?? null),
  ]);
  const inserted = rows.filter((r) => r.inserted).length;
  return { inserted, updated: rows.length - inserted };
}
