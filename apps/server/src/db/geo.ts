// PostGIS column types for Drizzle (docs/adr/0003-drizzle-orm.md).
import { customType } from "drizzle-orm/pg-core";
import { parseEwkbPoint } from "../lib/ewkb";

export interface LonLat {
  lon: number;
  lat: number;
}

/** geometry(Point, 4326) ↔ { lon, lat }. Writes EWKT so the SRID is always set. */
export const pointGeom = customType<{ data: LonLat; driverData: string }>({
  dataType: () => "geometry(Point, 4326)",
  toDriver: (v) => `SRID=4326;POINT(${v.lon} ${v.lat})`,
  fromDriver: (v) => parseEwkbPoint(v),
});

/**
 * Other geometry columns (Polygon, MultiLineStringM, generic Geometry). Values pass through as
 * hex EWKB (read) / EWKT (write); real work on these happens in raw SQL with ST_* functions.
 */
export function geometryCol(type: string) {
  return customType<{ data: string; driverData: string }>({
    dataType: () => `geometry(${type}, 4326)`,
  });
}

export const citext = customType<{ data: string }>({
  dataType: () => "citext",
});
