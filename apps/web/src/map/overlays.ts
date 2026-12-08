// Map overlays: collections (points, lines, areas) and tracks' visits/trips
// (docs/adr/0018-tracks-and-collections.md).
import type { GeoFeatureCollection, MarkerIcon, SegmentOut } from "@outside/shared";
import type { FeatureCollection } from "geojson";

export interface Overlay {
  /** A collection's id, `visits-<trackId>`, or `shown-<id>` for a single place/note. */
  id: string;
  kind: "collection" | "segments";
  /** The default colour; a feature's own `styleColor` (collections) or `color` (trips by mode) wins. */
  color: string;
  /** Collections: their default marker, size, opacity and line width. Features may set their own. */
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
