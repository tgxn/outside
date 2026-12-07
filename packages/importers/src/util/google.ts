// Small helpers shared by the Google importers.
import type { GeoGeometry } from "../types";
import { fromE7, validLatLon } from "./geo";

/** Google activity names → lower-case mode ("IN_PASSENGER_VEHICLE" → "in_passenger_vehicle"). */
export const googleMode = (t: unknown): string | null => {
  if (typeof t !== "string" || t === "") return null;
  const m = t.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return m === "unknown_activity_type" ? "unknown" : m;
};

export interface E7 {
  latitudeE7?: number;
  longitudeE7?: number;
  latE7?: number;
  lngE7?: number;
}

/** [lon, lat] from either E7 naming, or null. */
export function e7LonLat(p: E7 | undefined | null): [number, number] | null {
  if (!p) return null;
  const la = p.latitudeE7 ?? p.latE7;
  const lo = p.longitudeE7 ?? p.lngE7;
  if (typeof la !== "number" || typeof lo !== "number") return null;
  const lat = fromE7(la, 90);
  const lon = fromE7(lo, 180);
  return validLatLon(lat, lon) && !(lat === 0 && lon === 0) ? [lon, lat] : null;
}

export function pointGeom(c: [number, number]): GeoGeometry {
  return { type: "Point", coordinates: c };
}

/** A LineString from coordinates (consecutive duplicates removed); a Point if only one is left. */
export function lineGeom(coords: [number, number][]): GeoGeometry | null {
  const out: [number, number][] = [];
  for (const c of coords) {
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== c[0] || prev[1] !== c[1]) out.push(c);
  }
  if (out.length === 0) return null;
  if (out.length === 1) return pointGeom(out[0]!);
  return { type: "LineString", coordinates: out };
}

/** "TYPE_HOME" / "HOME" / "INFERRED_HOME" → "Home". */
export function semanticLabel(t: unknown): string | null {
  if (typeof t !== "string") return null;
  const s = t.replace(/^(TYPE_|INFERRED_)/, "").toLowerCase();
  if (s === "unknown" || s === "" || s === "searched_address" || s === "aliased_location") return null;
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
}

/** First line of an address, for naming places that have no name. */
export const addressName = (a: unknown): string | null =>
  typeof a === "string" && a.trim() !== "" ? (a.split(/\n|,/)[0]?.trim() ?? null) : null;
