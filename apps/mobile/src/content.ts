// Local notes & places. Every edit is written locally first (works offline), queued in the outbox,
// and pushed by the sync engine. IDs are client-generated UUIDv7 (docs/adr/0005-ids-and-time.md).
import type { GeoPoint, NoteData, PlaceData, SyncEntity } from "@outside/shared";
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
  updatedAt: number;
  syncState: SyncState;
  syncError: string | null;
}

interface NoteRow {
  id: string;
  ts: number;
  lon: number;
  lat: number;
  title: string | null;
  body: string | null;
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
  updated_at: number;
  sync_state: SyncState;
  sync_error: string | null;
}

const toNote = (r: NoteRow): Note => ({
  id: r.id,
  ts: r.ts,
  lon: r.lon,
  lat: r.lat,
  title: r.title,
  body: r.body,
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
  const title = input.title.trim() || null;
  const body = input.body.trim() || null;
  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO notes (id, ts, lon, lat, title, body, updated_at, deleted_at, sync_state, sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL)
       ON CONFLICT(id) DO UPDATE SET ts = excluded.ts, lon = excluded.lon, lat = excluded.lat, title = excluded.title,
         body = excluded.body, updated_at = excluded.updated_at, deleted_at = NULL, sync_state = 'pending', sync_error = NULL`,
      [id, ts, input.lon, input.lat, title, body, now],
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
  db.withTransactionSync(() => {
    db.runSync(
      `INSERT INTO places (id, name, notes, geom, radius_m, source, updated_at, deleted_at, sync_state, sync_error)
       VALUES (?, ?, ?, ?, ?, 'manual', ?, NULL, 'pending', NULL)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, notes = excluded.notes, geom = excluded.geom,
         radius_m = excluded.radius_m, updated_at = excluded.updated_at, deleted_at = NULL,
         sync_state = 'pending', sync_error = NULL`,
      [id, input.name.trim(), notes, JSON.stringify(geom), input.radiusM, now],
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

/** Re-render when local data changes (edits or sync). */
export function useDataVersion(): number {
  return useSyncExternalStore(subscribeData, dataVersion);
}
