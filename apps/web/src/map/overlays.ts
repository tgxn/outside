// Map overlays: the collections that are on, with their points, lines and areas
// (docs/adr/0018-tracks-and-collections.md).
import type { GeoFeatureCollection, MarkerIcon } from "@outside/shared";
import type { FeatureCollection } from "geojson";

export interface Overlay {
  /** A collection's id, or `shown-<id>` for a single place/note. */
  id: string;
  /** The default colour; a feature's own `styleColor` wins. */
  color: string;
  /** Their default marker, size, opacity and line width. Features may set their own. */
  icon?: MarkerIcon | null;
  size?: number;
  opacity?: number;
  width?: number;
  data: FeatureCollection;
}

export const asCollection = (g: GeoFeatureCollection): FeatureCollection => g as unknown as FeatureCollection;
