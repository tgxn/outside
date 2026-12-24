// The collections whose places and notes the map shows, picked in the Map layers panel (app/(paired)/layers.tsx)
// and kept in the meta table (null: the defaults, src/lib/mapMarkers.ts). The map re-renders when they change.
import { useMemo, useSyncExternalStore } from "react";
import { type Collection, listCollections, useDataVersion } from "./content";
import { getMeta, setMeta } from "./db";
import { shownCollections } from "./lib/mapMarkers";

const KEY = "map_collections";

function read(): string[] | null {
  try {
    const v = JSON.parse(getMeta(KEY) ?? "null") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

let current: string[] | null | undefined;
const listeners = new Set<() => void>();

function snapshot(): string[] | null {
  if (current === undefined) current = read();
  return current;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Picks the collections to show (null: back to the defaults). */
export function pickCollections(next: string[] | null): void {
  setMeta(KEY, JSON.stringify(next));
  current = next;
  listeners.forEach((fn) => fn());
}

/** Every collection, and those the map shows. */
export function useMapCollections(): { collections: Collection[]; shown: Collection[] } {
  const version = useDataVersion();
  const picked = useSyncExternalStore(subscribe, snapshot);
  const collections = useMemo(() => listCollections(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => shownCollections(collections, picked), [collections, picked]);
  return { collections, shown };
}
