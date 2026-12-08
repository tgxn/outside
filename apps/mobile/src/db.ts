// App database (separate from the tracker's FixStore): notes/places mirror + outbox for offline sync
// (docs/07-mobile-app.md#js-app-data-expo-sqlite, docs/adr/0012-offline-sync-lww.md).
import * as SQLite from "expo-sqlite";

// Named for Outside 0.4, which started afresh (docs/adr/0021-fresh-start.md): an install over 0.3 gets a new,
// empty file rather than one whose tables use the old names. 0.3's "outside-app.db" is left unread.
export const db = SQLite.openDatabaseSync("outside.db");

db.execSync(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, lon REAL NOT NULL, lat REAL NOT NULL,
  title TEXT, body TEXT, place_id TEXT, collection_ids TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL, deleted_at INTEGER,
  sync_state TEXT NOT NULL DEFAULT 'pending', sync_error TEXT);
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, notes TEXT, geom TEXT NOT NULL, radius_m REAL, source TEXT,
  collection_ids TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL, deleted_at INTEGER,
  sync_state TEXT NOT NULL DEFAULT 'pending', sync_error TEXT);
CREATE TABLE IF NOT EXISTS synced_misc (
  entity TEXT NOT NULL, id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
  op TEXT NOT NULL, updated_at INTEGER NOT NULL, payload TEXT);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`);

export function getMeta(key: string): string | null {
  return db.getFirstSync<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db.runSync("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [
    key,
    value,
  ]);
}

// Tiny change notifier so screens re-read after local edits or a sync.
type Listener = () => void;
const listeners = new Set<Listener>();
let version = 0;

export function notifyDataChanged(): void {
  version++;
  for (const l of listeners) l();
}

export function subscribeData(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function dataVersion(): number {
  return version;
}
