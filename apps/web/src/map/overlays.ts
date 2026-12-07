// Map overlays: layers, places and visits/trips drawn from a map's items (docs/16-maps-and-library.md).
import type { GeoFeatureCollection, MapItemStyle, SegmentOut } from "@outside/shared";
import type { FeatureCollection } from "geojson";

export interface Overlay {
  /** Map item id. */
  id: string;
  kind: "layer" | "places" | "segments";
  color: string;
  opacity?: number;
  /** The item's icon / size / width overrides. */
  style?: MapItemStyle | null;
  data: FeatureCollection;
}

/** Imported features may carry their own colour (My Maps); otherwise the item's colour. */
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
