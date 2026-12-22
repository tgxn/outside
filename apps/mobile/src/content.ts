// Local notes & places. Every edit is written locally first (works offline), queued in the outbox,
// and pushed by the sync engine. IDs are client-generated UUIDv7 (docs/adr/0005-ids-and-time.md).
import type { CollectionData, FolderData, GeoPoint, ItemStyle, NoteData, PlaceData, SyncEntity } from "@outside/shared";
import { useSyncExternalStore } from "react";
import { v7 } from "uuid";
import { dataVersion, db, notifyDataChanged, subscribeData } from "./db";
import { scheduleSync } from "./sync";

export type SyncState = "synced" | "pending" | "conflict";

export interface Note {
  id: string;
  ts: number;
  lon: number;
  lat: number;
  title: string | null;
  body: string | null;
  /** The collections it's in (synced from the server; a new one is in My places). */
  collectionIds: string[];
  /** Its own style, set on the web (null: it follows its collection). */
  style: ItemStyle | null;
  updatedAt: number;
  syncState: SyncState;
  syncError: string | null;
}

export interface Place {
  id: string;
  name: string;
  notes: string | null;
  lon: number;
  lat: number;
  radiusM: number | null;
  collectionIds: string[];
  style: ItemStyle | null;
  updatedAt: number;
  syncState: SyncState;
  syncError: string | null;
}

/** A collection, as synced (its contents are the places' and notes' collectionIds). */
export interface Collection extends CollectionData {
  id: string;
  /** Its folder's name, for ordering like the web. */
  folderName: string | null;
}

interface NoteRow {
  id: string;
  ts: number;
  lon: number;
  lat: number;
  title: string | null;
  body: string | null;
  collection_ids: string;
  style: string | null;
  updated_at: number;
  sync_state: SyncState;
  sync_error: string | null;
}

interface PlaceRow {
  id: string;
  name: string;
  notes: string | null;
  geom: string;
  radius_m: number | null;
  collection_ids: string;
  style: string | null;
  updated_at: number;
  sync_state: SyncState;
  sync_error: string | null;
}

function parseJson<T>(v: string | null): T | null {
  if (!v) return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}

const toNote = (r: NoteRow): Note => ({
  id: r.id,
  ts: r.ts,
  lon: r.lon,
  lat: r.lat,
  title: r.title,
  body: r.body,
  collectionIds: parseJson<string[]>(r.collection_ids) ?? [],
  style: parseJson<ItemStyle>(r.style),
  updatedAt: r.updated_at,
  syncState: r.sync_state,
  syncError: r.sync_error,
});

function centroid(geomJson: string): [number, number] {
  const g = JSON.parse(geomJson) as { type: string; coordinates: unknown };
  if (g.type === "Point") return g.coordinates as [number, number];
  const ring = (g.coordinates as [number, number][][])[0] ?? [];
  const n = Math.max(ring.length - 1, 1);
  const sum = ring.slice(0, n).reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
  return [sum[0] / n, sum[1] / n];
}

const toPlace = (r: PlaceRow): Place => {
  const [lon, lat] = centroid(r.geom);
  return {
    id: r.id,
    name: r.name,
    notes: r.notes,
    lon,
    lat,
    radiusM: r.radius_m,
    collectionIds: parseJson<string[]>(r.collection_ids) ?? [],
    style: parseJson<ItemStyle>(r.style),
    updatedAt: r.updated_at,
    syncState: r.sync_state,
    syncError: r.sync_error,
  };
};

/** Queue a change; only the newest change per entity matters (full-row last-write-wins). */
function enqueue(entity: SyncEntity, id: string, op: "upsert" | "delete", updatedAt: number, payload?: unknown) {
  db.runSync("DELETE FROM outbox WHERE entity_id = ?", [id]);
  db.runSync("INSERT INTO outbox (entity, entity_id, op, updated_at, payload) VALUES (?, ?, ?, ?, ?)", [
    entity,
    id,
    op,
    updatedAt,
    payload === undefined ? null : JSON.stringify(payload),
  ]);
}

const point = (lon: number, lat: number): GeoPoint => ({ type: "Point", coordinates: [lon, lat] });

// ---------- notes ----------

export function listNotes(): Note[] {
  return db.getAllSync<NoteRow>("SELECT * FROM notes WHERE deleted_at IS NULL ORDER BY ts DESC").map(toNote);
}

export function getNote(id: string): Note | null {
  const r = db.getFirstSync<NoteRow>("SELECT * FROM notes WHERE id = ?", [id]);
  return r ? toNote(r) : null;
}

export function saveNote(input: {
  id?: string;
  ts?: number;
  lon: number;
  lat: number;
  title: string;
  body: string;
}): string {
  const id = input.id ?? v7();
  const now = Date.now();
  const ts = input.ts ?? now;
  const collections = newCollectionIds();
  const title = input.title.trim() || null;
  const body = input.body.trim() || null;
  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO notes (id, ts, lon, lat, title, body, collection_ids, updated_at, deleted_at, sync_state, sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL)
       ON CONFLICT(id) DO UPDATE SET ts = excluded.ts, lon = excluded.lon, lat = excluded.lat, title = excluded.title,
         body = excluded.body, updated_at = excluded.updated_at, deleted_at = NULL, sync_state = 'pending', sync_error = NULL`,
      [id, ts, input.lon, input.lat, title, body, collections, now],
    );
    const data: NoteData = { ts, geom: point(input.lon, input.lat), title, body };
    enqueue("note", id, "upsert", now, data);
  });
  notifyDataChanged();
  scheduleSync();
  return id;
}

export function deleteNote(id: string): void {
  const now = Date.now();
  db.withTransactionSync(() => {
    db.runSync("UPDATE notes SET deleted_at = ?, updated_at = ?, sync_state = 'pending' WHERE id = ?", [now, now, id]);
    enqueue("note", id, "delete", now);
  });
  notifyDataChanged();
  scheduleSync();
}

// ---------- places ----------

export function listPlaces(): Place[] {
  return db.getAllSync<PlaceRow>("SELECT * FROM places WHERE deleted_at IS NULL ORDER BY name").map(toPlace);
}

export function getPlace(id: string): Place | null {
  const r = db.getFirstSync<PlaceRow>("SELECT * FROM places WHERE id = ?", [id]);
  return r ? toPlace(r) : null;
}

export function savePlace(input: {
  id?: string;
  name: string;
  notes: string;
  lon: number;
  lat: number;
  radiusM: number;
}): string {
  const id = input.id ?? v7();
  const now = Date.now();
  const geom = point(input.lon, input.lat);
  const notes = input.notes.trim() || null;
  const collections = newCollectionIds();
  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO places (id, name, notes, geom, radius_m, source, collection_ids, updated_at, deleted_at, sync_state, sync_error)
       VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, NULL, 'pending', NULL)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, notes = excluded.notes, geom = excluded.geom,
         radius_m = excluded.radius_m, updated_at = excluded.updated_at, deleted_at = NULL,
         sync_state = 'pending', sync_error = NULL`,
      [id, input.name.trim(), notes, JSON.stringify(geom), input.radiusM, collections, now],
    );
    const data: PlaceData = { name: input.name.trim(), notes, geom, radiusM: input.radiusM, source: "manual" };
    enqueue("place", id, "upsert", now, data);
  });
  notifyDataChanged();
  scheduleSync();
  return id;
}

export function deletePlace(id: string): void {
  const now = Date.now();
  db.withTransactionSync(() => {
    db.runSync("UPDATE places SET deleted_at = ?, updated_at = ?, sync_state = 'pending' WHERE id = ?", [now, now, id]);
    enqueue("place", id, "delete", now);
  });
  notifyDataChanged();
  scheduleSync();
}

// ---------- collections ----------

/** Every collection, in the web's order: by folder (none first), My places first, then by name. */
export function listCollections(): Collection[] {
  const rows = db.getAllSync<{ entity: string; id: string; data: string }>(
    "SELECT entity, id, data FROM synced_misc WHERE deleted_at IS NULL AND data IS NOT NULL",
  );
  const folders = new Map<string, string>();
  for (const r of rows) {
    const d = r.entity === "folder" ? parseJson<FolderData>(r.data) : null;
    if (d) folders.set(r.id, d.name);
  }
  const out: Collection[] = [];
  for (const r of rows) {
    const d = r.entity === "collection" ? parseJson<CollectionData>(r.data) : null;
    if (d) out.push({ ...d, id: r.id, folderName: d.folderId ? (folders.get(d.folderId) ?? null) : null });
  }
  const lower = (v: string) => v.toLowerCase();
  return out.sort(
    (a, b) =>
      (a.folderName === null ? -1 : 0) - (b.folderName === null ? -1 : 0) ||
      lower(a.folderName ?? "").localeCompare(lower(b.folderName ?? "")) ||
      (a.system ? -1 : 0) - (b.system ? -1 : 0) ||
      lower(a.name).localeCompare(lower(b.name)),
  );
}

/**
 * Where a place or note made here goes: My places, as the server will put it (it fills in My places for a new
 * one that names no collection). Stored locally too, so the map shows it before the next sync. The push
 * doesn't send it, so editing an existing one never changes its collections.
 */
function newCollectionIds(): string {
  const mine = listCollections().find((c) => c.system === "my-places");
  return JSON.stringify(mine ? [mine.id] : []);
}

/** Re-render when local data changes (edits or sync). */
export function useDataVersion(): number {
  return useSyncExternalStore(subscribeData, dataVersion);
}
