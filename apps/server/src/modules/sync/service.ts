// Offline-first sync for user content (docs/06-api.md#sync, docs/adr/0012-offline-sync-lww.md).
// Last write wins by the client's edit time (updated_at); every applied write takes a new seq from
// sync_seq, which is the pull cursor. Deletes are soft (deleted_at) so other devices learn about them.
import type {
  NoteData,
  PlaceData,
  SyncChangeIn,
  SyncEntity,
  SyncPushResult,
  SyncRow,
  CollectionData,
} from "@outside/shared";
import { syncDataSchemas } from "@outside/shared/validators";
import type { PoolClient } from "pg";
import type { AppContext } from "../../context";
import { myPlacesId } from "../places/common";

const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;
const TS = (p: string) => `timestamptz 'epoch' + ${p}::bigint * interval '1 millisecond'`;

interface TableDef {
  table: string;
  /** json_build_object(...) of the entity's data columns. */
  data: string;
}

const TABLES: Record<SyncEntity, TableDef> = {
  place: {
    table: "places",
    data: `json_build_object('name', name, 'notes', notes, 'geom', ST_AsGeoJSON(geom)::json, 'radiusM', radius_m,
             'source', source, 'externalIds', external_ids, 'collectionIds', collection_ids, 'style', style)`,
  },
  note: {
    table: "notes",
    data: `json_build_object('ts', (extract(epoch FROM ts) * 1000)::float8, 'geom', ST_AsGeoJSON(geom)::json,
             'title', title, 'body', body, 'placeId', place_id, 'collectionIds', collection_ids, 'style', style)`,
  },
  collection: {
    table: "collections",
    data: `json_build_object('name', name, 'color', color, 'icon', icon, 'folderId', folder_id,
             'description', description, 'style', style, 'system', system)`,
  },
  folder: { table: "folders", data: `json_build_object('name', name, 'color', color)` },
};

function rowSelect(entity: SyncEntity): string {
  const t = TABLES[entity];
  return `SELECT '${entity}' AS entity, id, seq::float8 AS seq,
                 (extract(epoch FROM updated_at) * 1000)::float8 AS "updatedAt",
                 (extract(epoch FROM deleted_at) * 1000)::float8 AS "deletedAt",
                 CASE WHEN deleted_at IS NULL THEN ${t.data} END AS data
            FROM ${t.table}`;
}

function normalise(r: SyncRow): SyncRow {
  return { ...r, updatedAt: Math.round(r.updatedAt), deletedAt: r.deletedAt === null ? null : Math.round(r.deletedAt) };
}

/**
 * A new place or note that names no collection goes into My places ($MP, the owner's). Only when it's
 * new: an update that sends a list keeps it, even an empty one.
 */
const NEW_COLLECTION_IDS = (p: string, myPlaces: string) =>
  `CASE WHEN cardinality(${p}::uuid[]) = 0 AND ${myPlaces}::uuid IS NOT NULL THEN ARRAY[${myPlaces}::uuid] ELSE ${p}::uuid[] END`;

/**
 * Upsert statements per entity. $1 id, $2 owner, $3 updatedAt (ms), then entity columns. Columns only the
 * web edits (style, a collection's description) aren't touched, so a phone can't erase them.
 *
 * On update, a field the payload leaves out keeps its stored value: the phone's editor sends only what it
 * shows, so editing a place there must not drop it from its collections or lose its import ids. A place's
 * `source` is where it came from, so only its creation sets it.
 */
const UPSERT: Record<SyncEntity, { sql: string; params: (d: never, myPlaces: string | null) => unknown[] }> = {
  place: {
    sql: `INSERT INTO places (id, owner_id, updated_at, deleted_at, name, notes, geom, radius_m, source, external_ids, collection_ids)
          VALUES ($1, $2, ${TS("$3")}, NULL, $4, $5, ST_SetSRID(ST_GeomFromGeoJSON($6), 4326), $7, $8, $9::jsonb,
                  ${NEW_COLLECTION_IDS("$10", "$11")})
          ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, deleted_at = NULL, seq = nextval('sync_seq'),
            name = EXCLUDED.name, notes = EXCLUDED.notes, geom = EXCLUDED.geom, radius_m = EXCLUDED.radius_m,
            external_ids = CASE WHEN $12::boolean THEN EXCLUDED.external_ids ELSE places.external_ids END,
            collection_ids = CASE WHEN $13::boolean THEN $10::uuid[] ELSE places.collection_ids END`,
    params: (d: PlaceData, myPlaces) => [
      d.name,
      d.notes ?? null,
      JSON.stringify(d.geom),
      d.radiusM ?? (d.geom.type === "Point" ? 75 : null),
      d.source ?? "manual",
      d.externalIds ? JSON.stringify(d.externalIds) : null,
      d.collectionIds ?? [],
      myPlaces,
      d.externalIds !== undefined,
      d.collectionIds !== undefined,
    ],
  },
  note: {
    sql: `INSERT INTO notes (id, owner_id, updated_at, deleted_at, ts, geom, title, body, place_id, collection_ids)
          VALUES ($1, $2, ${TS("$3")}, NULL, ${TS("$4")}, ST_SetSRID(ST_GeomFromGeoJSON($5), 4326), $6, $7, $8,
                  ${NEW_COLLECTION_IDS("$9", "$10")})
          ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, deleted_at = NULL, seq = nextval('sync_seq'),
            ts = EXCLUDED.ts, geom = EXCLUDED.geom, title = EXCLUDED.title, body = EXCLUDED.body,
            place_id = CASE WHEN $11::boolean THEN EXCLUDED.place_id ELSE notes.place_id END,
            collection_ids = CASE WHEN $12::boolean THEN $9::uuid[] ELSE notes.collection_ids END`,
    params: (d: NoteData, myPlaces) => [
      d.ts,
      JSON.stringify(d.geom),
      d.title ?? null,
      d.body ?? null,
      d.placeId ?? null,
      d.collectionIds ?? [],
      myPlaces,
      d.placeId !== undefined,
      d.collectionIds !== undefined,
    ],
  },
  collection: {
    // A client that doesn't know about icons (older app) leaves the icon as it is.
    sql: `INSERT INTO collections (id, owner_id, updated_at, deleted_at, name, color, folder_id, icon)
          VALUES ($1, $2, ${TS("$3")}, NULL, $4, $5, $6, $7)
          ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, deleted_at = NULL, seq = nextval('sync_seq'),
            name = EXCLUDED.name, color = EXCLUDED.color, folder_id = EXCLUDED.folder_id,
            icon = CASE WHEN $8::boolean THEN EXCLUDED.icon ELSE collections.icon END`,
    params: (d: CollectionData) => [d.name, d.color ?? null, d.folderId ?? null, d.icon ?? null, d.icon !== undefined],
  },
  folder: {
    sql: `INSERT INTO folders (id, owner_id, updated_at, deleted_at, name, color)
          VALUES ($1, $2, ${TS("$3")}, NULL, $4, $5)
          ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, deleted_at = NULL, seq = nextval('sync_seq'),
            name = EXCLUDED.name, color = EXCLUDED.color`,
    params: (d: { name: string; color?: string | null }) => [d.name, d.color ?? null],
  },
};

type Result = SyncPushResult["results"][number];

async function readRow(c: PoolClient, entity: SyncEntity, id: string): Promise<SyncRow | undefined> {
  const { rows } = await c.query<SyncRow>(`${rowSelect(entity)} WHERE id = $1`, [id]);
  return rows[0] ? normalise(rows[0]) : undefined;
}

/** References must point at the same user's rows (an FK alone would accept someone else's). */
async function referencesOk(c: PoolClient, ownerId: string, entity: SyncEntity, data: unknown): Promise<boolean> {
  const ref =
    entity === "note"
      ? { table: "places", id: (data as NoteData).placeId }
      : entity === "collection"
        ? { table: "folders", id: (data as { folderId?: string | null }).folderId }
        : null;
  if (!ref?.id) return true;
  const { rowCount } = await c.query(`SELECT 1 FROM ${ref.table} WHERE id = $1 AND owner_id = $2`, [ref.id, ownerId]);
  return rowCount === 1;
}

async function applyChange(
  c: PoolClient,
  ownerId: string,
  ch: SyncChangeIn,
  now: number,
  myPlaces: string | null,
): Promise<Result> {
  const t = TABLES[ch.entity];
  if (ch.updatedAt > now + MAX_FUTURE_MS) return { id: ch.id, status: "rejected", reason: "updated_at_future" };

  const { rows } = await c.query<{ owner_id: string; updated_ms: number }>(
    `SELECT owner_id, (extract(epoch FROM updated_at) * 1000)::float8 AS updated_ms FROM ${t.table} WHERE id = $1 FOR UPDATE`,
    [ch.id],
  );
  const existing = rows[0];
  if (existing && existing.owner_id !== ownerId) return { id: ch.id, status: "rejected", reason: "not_found" };
  if (existing && Math.round(existing.updated_ms) >= ch.updatedAt) {
    return { id: ch.id, status: "stale", server: await readRow(c, ch.entity, ch.id) };
  }

  if (ch.op === "delete") {
    // Deleting something the server never saw (created and deleted offline) is a no-op.
    if (existing) {
      await c.query(
        `UPDATE ${t.table} SET deleted_at = ${TS("$2")}, updated_at = ${TS("$2")}, seq = nextval('sync_seq') WHERE id = $1`,
        [ch.id, ch.updatedAt],
      );
    }
    return { id: ch.id, status: "applied" };
  }

  const parsed = syncDataSchemas[ch.entity].safeParse(ch.data);
  if (!parsed.success) return { id: ch.id, status: "rejected", reason: "invalid" };
  if (!(await referencesOk(c, ownerId, ch.entity, parsed.data))) {
    return { id: ch.id, status: "rejected", reason: "reference" };
  }
  const u = UPSERT[ch.entity];
  await c.query(u.sql, [ch.id, ownerId, ch.updatedAt, ...u.params(parsed.data as never, myPlaces)]);
  return { id: ch.id, status: "applied" };
}

/** Apply changes in order. Each runs in its own savepoint so one bad change can't sink the batch. */
export async function pushChanges(ctx: AppContext, ownerId: string, changes: SyncChangeIn[]): Promise<Result[]> {
  const c = await ctx.pool.connect();
  const results: Result[] = [];
  const now = Date.now();
  try {
    // Only needed when a phone adds a place or note.
    const myPlaces = changes.some((ch) => ch.op === "upsert" && (ch.entity === "place" || ch.entity === "note"))
      ? await myPlacesId(ctx.pool, ownerId)
      : null;
    await c.query("BEGIN");
    for (const ch of changes) {
      await c.query("SAVEPOINT change");
      try {
        results.push(await applyChange(c, ownerId, ch, now, myPlaces));
        await c.query("RELEASE SAVEPOINT change");
      } catch (err) {
        await c.query("ROLLBACK TO SAVEPOINT change");
        ctx.log.warn({ err, entity: ch.entity, id: ch.id }, "sync change failed");
        results.push({ id: ch.id, status: "rejected", reason: "error" });
      }
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return results;
}

/** Everything of this user's with seq > since, oldest first. */
export async function pullChanges(
  ctx: AppContext,
  ownerId: string,
  since: number,
  limit: number,
): Promise<{ changes: SyncRow[]; cursor: number; hasMore: boolean }> {
  const union = (Object.keys(TABLES) as SyncEntity[])
    .map((e) => `${rowSelect(e)} WHERE owner_id = $1 AND seq > $2`)
    .join("\nUNION ALL\n");
  const { rows } = await ctx.pool.query<SyncRow>(`${union}\nORDER BY seq LIMIT $3`, [ownerId, since, limit]);
  const changes = rows.map(normalise);
  return {
    changes,
    cursor: changes.length ? changes[changes.length - 1]!.seq : since,
    hasMore: changes.length === limit,
  };
}
