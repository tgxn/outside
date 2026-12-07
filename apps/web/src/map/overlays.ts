// Map overlays: custom maps (points, lines, areas) and tracks' visits/trips
// (docs/adr/0018-tracks-and-custom-maps.md).
import type { GeoFeatureCollection, MarkerIcon, SegmentOut } from "@outside/shared";
import type { FeatureCollection } from "geojson";

export interface Overlay {
  /** A custom map's id, `visits-<trackId>`, or `shown-<id>` for a single place/note. */
  id: string;
  kind: "custom" | "segments";
  /** The default colour; a feature's own `styleColor` (custom maps) or `color` (trips by mode) wins. */
  color: string;
  /** Custom maps: their default marker, size, opacity and line width. Features may set their own. */
  icon?: MarkerIcon | null;
  size?: number;
  opacity?: number;
  width?: number;
  data: FeatureCollection;
}

export const asCollection = (g: GeoFeatureCollection): FeatureCollection => g as unknown as FeatureCollection;

/** Visits & trips as features; `colorOf` gives a trip its own colour (e.g. by travel mode). */
export function segmentFeatures(items: SegmentOut[], colorOf?: (s: SegmentOut) => string): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: items
      .filter((s) => s.geom)
      .map((s) => ({
        type: "Feature",
        id: s.id,
        properties: {
          kind: s.kind,
          name: s.kind === "stay" ? (s.placeName ?? "Stay") : (s.mode ?? "Trip").replace(/_/g, " "),
          startTs: s.startTs,
          endTs: s.endTs,
          distanceM: s.distanceM ?? undefined,
          ...(colorOf && s.kind === "move" ? { color: colorOf(s) } : {}),
        },
        geometry: s.geom as FeatureCollection["features"][number]["geometry"],
      })),
  };
}

/**
 * [west, south, east, north] of the coordinates, or null. With many coordinates the extreme 1% on
 * each side is ignored, so one mislocated raw fix doesn't zoom the map out to the whole world.
 */
export function robustBounds(xs: number[], ys: number[]): [number, number, number, number] | null {
  if (xs.length === 0) return null;
  const sx = [...xs].sort((a, b) => a - b);
  const sy = [...ys].sort((a, b) => a - b);
  const trim = xs.length >= 100 ? Math.floor(xs.length * 0.01) : 0;
  const lo = trim;
  const hi = xs.length - 1 - trim;
  return [sx[lo]!, sy[lo]!, sx[hi]!, sy[hi]!];
}

export function featureBounds(collections: FeatureCollection[]): [number, number, number, number] | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const visit = (c: unknown) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number" && typeof c[1] === "number") {
      xs.push(c[0]);
      ys.push(c[1] as number);
      return;
    }
    for (const sub of c) visit(sub);
  };
  for (const fc of collections)
    for (const f of fc.features) if (f.geometry && "coordinates" in f.geometry) visit(f.geometry.coordinates);
  return robustBounds(xs, ys);
}
