// Sync engine: push the outbox, then pull everything newer than our cursor (docs/06-api.md#sync).
// Triggers: app foreground, connectivity regained, after local edits (debounced), pull-to-refresh.
import type { ApiClient, NoteData, PlaceData, SyncChangeIn, SyncRow } from "@outside/shared";
import { db, getMeta, notifyDataChanged, setMeta } from "./db";

interface OutboxRow {
  seq: number;
  entity: SyncChangeIn["entity"];
  entity_id: string;
  op: SyncChangeIn["op"];
  updated_at: number;
  payload: string | null;
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  conflicts: number;
}

let apiRef: ApiClient | null = null;
let running: Promise<SyncResult> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Called by the session once paired (and with null when unpaired). */
export function setSyncApi(api: ApiClient | null): void {
  apiRef = api;
}

/**
 * Called on pairing. A different device than last time (another server, a server that was reset, or a new
 * device) starts the synced copy afresh, so the next sync pulls everything from it instead of resuming an old
 * cursor. Unsent local edits stay and are pushed. Re-pairing the same device (after a revoke) keeps it all.
 */
export function startSyncFor(deviceId: string): void {
  if (getMeta("sync_device") === deviceId) return;
  db.withTransactionSync(() => {
    db.runSync("DELETE FROM notes WHERE id NOT IN (SELECT entity_id FROM outbox)");
    db.runSync("DELETE FROM places WHERE id NOT IN (SELECT entity_id FROM outbox)");
    db.runSync("DELETE FROM synced_misc");
    db.runSync("DELETE FROM meta WHERE key IN ('sync_cursor', 'last_sync_at')");
    setMeta("sync_device", deviceId);
  });
  notifyDataChanged();
}

/** Debounced sync after a local edit. */
export function scheduleSync(delayMs = 2000): void {
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow().catch(() => undefined), delayMs);
}

export function pendingCount(): number {
  return db.getFirstSync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")?.n ?? 0;
}

function hasPendingLocal(id: string): boolean {
  return (db.getFirstSync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE entity_id = ?", [id])?.n ?? 0) > 0;
}

/** Overwrite the local copy with the server's row. */
function applyServerRow(r: SyncRow): void {
  if (r.entity === "note") {
    if (r.deletedAt !== null || !r.data) {
      db.runSync("UPDATE notes SET deleted_at = ?, updated_at = ?, sync_state = 'synced' WHERE id = ?", [
        r.deletedAt ?? r.updatedAt,
        r.updatedAt,
        r.id,
      ]);
      return;
    }
    const d = r.data as NoteData;
    db.runSync(
      `INSERT OR REPLACE INTO notes (id, ts, lon, lat, title, body, place_id, collection_ids, style, updated_at, deleted_at, sync_state, sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'synced', NULL)`,
      [
        r.id,
        d.ts,
        d.geom.coordinates[0],
        d.geom.coordinates[1],
        d.title ?? null,
        d.body ?? null,
        d.placeId ?? null,
        JSON.stringify(d.collectionIds ?? []),
        d.style ? JSON.stringify(d.style) : null,
        r.updatedAt,
      ],
    );
  } else if (r.entity === "place") {
    if (r.deletedAt !== null || !r.data) {
      db.runSync("UPDATE places SET deleted_at = ?, updated_at = ?, sync_state = 'synced' WHERE id = ?", [
        r.deletedAt ?? r.updatedAt,
        r.updatedAt,
        r.id,
      ]);
      return;
    }
    const d = r.data as PlaceData;
    db.runSync(
      `INSERT OR REPLACE INTO places (id, name, notes, geom, radius_m, source, collection_ids, style, updated_at, deleted_at, sync_state, sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'synced', NULL)`,
      [
        r.id,
        d.name,
        d.notes ?? null,
        JSON.stringify(d.geom),
        d.radiusM ?? null,
        d.source ?? null,
        JSON.stringify(d.collectionIds ?? []),
        d.style ? JSON.stringify(d.style) : null,
        r.updatedAt,
      ],
    );
  } else {
    // Collections and folders: the map reads them (content.ts listCollections).
    db.runSync("INSERT OR REPLACE INTO synced_misc (entity, id, data, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?)", [
      r.entity,
      r.id,
      r.data ? JSON.stringify(r.data) : null,
      r.updatedAt,
      r.deletedAt,
    ]);
  }
}

function setState(entity: string, id: string, state: "synced" | "conflict", error: string | null): void {
  const table = entity === "note" ? "notes" : entity === "place" ? "places" : null;
  if (table) db.runSync(`UPDATE ${table} SET sync_state = ?, sync_error = ? WHERE id = ?`, [state, error, id]);
}

async function run(api: ApiClient): Promise<SyncResult> {
  const result: SyncResult = { pushed: 0, pulled: 0, conflicts: 0 };

  // 1. Push (in creation order, so a place is created before a note that references it).
  for (;;) {
    const rows = db.getAllSync<OutboxRow>("SELECT * FROM outbox ORDER BY seq LIMIT 200");
    if (rows.length === 0) break;
    const res = await api.sync.push({
      changes: rows.map((r) => ({
        entity: r.entity,
        id: r.entity_id,
        op: r.op,
        updatedAt: r.updated_at,
        data: r.payload ? (JSON.parse(r.payload) as SyncChangeIn["data"]) : undefined,
      })),
    });
    db.withTransactionSync(() => {
      res.results.forEach((out, i) => {
        const row = rows[i];
        if (!row) return;
        db.runSync("DELETE FROM outbox WHERE seq = ?", [row.seq]);
        const newer = hasPendingLocal(row.entity_id); // edited again while this push was in flight
        if (out.status === "applied") {
          result.pushed++;
          if (!newer) setState(row.entity, row.entity_id, "synced", null);
        } else if (out.status === "stale") {
          if (!newer && out.server) applyServerRow(out.server); // someone else's newer edit wins
        } else {
          result.conflicts++;
          setState(row.entity, row.entity_id, "conflict", out.reason ?? "rejected");
        }
      });
    });
    if (rows.length < 200) break;
  }

  // 2. Pull.
  let cursor = Number(getMeta("sync_cursor") ?? 0);
  for (;;) {
    const page = await api.sync.pull(cursor, 500);
    db.withTransactionSync(() => {
      for (const r of page.changes) {
        if (hasPendingLocal(r.id)) continue; // our unsent edit is newer; it will be pushed
        applyServerRow(r);
        result.pulled++;
      }
      setMeta("sync_cursor", String(page.cursor));
    });
    cursor = page.cursor;
    if (!page.hasMore) break;
  }

  setMeta("last_sync_at", String(Date.now()));
  notifyDataChanged();
  return result;
}

/** Run a sync now (coalesces concurrent calls). Throws on network errors; local data is untouched. */
export function syncNow(): Promise<SyncResult> {
  const api = apiRef;
  if (!api) return Promise.resolve({ pushed: 0, pulled: 0, conflicts: 0 });
  running ??= run(api).finally(() => {
    running = null;
  });
  return running;
}
