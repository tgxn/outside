// Which collections the Map tab shows, and each of their places' and notes' marker, the same as the web
// (apps/web/src/map/useMapContent.ts and MapView.tsx; docs/12-maps-and-themes.md#markers): an item's own style
// first, then its collection's, colours by position for collections without one, and a place or note in two
// shown collections drawn once, by the first. Pure, for tests.
import {
  collectionColor,
  collectionOnByDefault,
  COLLECTION_COLORS,
  DEFAULT_ITEM_STYLE,
  markerAnchor,
  markerImageId,
  type MarkerShape,
  NOTE_MARKER,
} from "@outside/map-styles";
import type { ItemStyle, MarkerIcon } from "@outside/shared";
import type { Feature, FeatureCollection, Point } from "geojson";

export interface MapCollection {
  id: string;
  name: string;
  color?: string | null;
  icon?: MarkerIcon | null;
  style?: ItemStyle | null;
  system?: string | null;
}

export interface MapItem {
  id: string;
  kind: "place" | "note";
  name: string;
  lon: number;
  lat: number;
  collectionIds: string[];
  style: ItemStyle | null;
  /** Made or edited here and not yet synced. */
  pending: boolean;
}

/** A marker image the map needs: `id` is markerImageId(shape, color, size). */
export interface MarkerImage {
  id: string;
  shape: MarkerShape;
  color: string;
  size: number;
}

/** The collections that are on, in list order: the ones picked, or until then My places and favourites. */
export function shownCollections<C extends MapCollection>(all: C[], picked: string[] | null): C[] {
  return picked ? all.filter((c) => picked.includes(c.id)) : all.filter(collectionOnByDefault);
}

/** A shown collection's colour: its own, else one by its position among those shown (as on the web). */
export const shownColor = (c: MapCollection, shown: MapCollection[]): string =>
  collectionColor(
    c,
    Math.max(
      0,
      shown.findIndex((s) => s.id === c.id),
    ),
  );

/**
 * Point features for the shown collections' places and notes, each with `icon` (a marker image id), `anchor`,
 * `opacity` and `name` for the map's symbol layer, plus the images they use.
 */
export function markerFeatures(
  shown: MapCollection[],
  items: MapItem[],
): { features: FeatureCollection<Point>; images: MarkerImage[] } {
  const myPlaces = shown.find((c) => c.system === "my-places")?.id;
  const byCollection = new Map<string, MapItem[]>();
  for (const item of items) {
    // Made here and not synced yet without a collection: the server will put it in My places.
    const ids = item.collectionIds.length === 0 && item.pending && myPlaces ? [myPlaces] : item.collectionIds;
    for (const id of ids) {
      const list = byCollection.get(id);
      if (list) list.push(item);
      else byCollection.set(id, [item]);
    }
  }

  const features: Feature<Point>[] = [];
  const images = new Map<string, MarkerImage>();
  const drawn = new Set<string>();
  shown.forEach((c, i) => {
    const color = collectionColor(c, i);
    for (const item of byCollection.get(c.id) ?? []) {
      if (drawn.has(item.id)) continue;
      drawn.add(item.id);
      const s = item.style ?? {};
      const shape: MarkerShape = s.icon ?? c.icon ?? (item.kind === "note" ? NOTE_MARKER : "dot");
      const size = s.size ?? c.style?.size ?? DEFAULT_ITEM_STYLE.size;
      // A colour that can't name an image falls back to the collection's, then the first default.
      const fill = [s.color, color, COLLECTION_COLORS[0]].find(
        (v): v is string => !!v && markerImageId(shape, v, size) !== null,
      )!;
      const id = markerImageId(shape, fill, size)!;
      if (!images.has(id)) images.set(id, { id, shape, color: fill, size });
      features.push({
        type: "Feature",
        id: item.id,
        properties: {
          id: item.id,
          kind: item.kind,
          name: item.name,
          icon: id,
          anchor: markerAnchor(shape),
          opacity: s.opacity ?? c.style?.opacity ?? DEFAULT_ITEM_STYLE.opacity,
        },
        geometry: { type: "Point", coordinates: [item.lon, item.lat] },
      });
    }
  });
  return { features: { type: "FeatureCollection", features }, images: [...images.values()] };
}
