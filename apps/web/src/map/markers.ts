// Marker images for collections' places and notes on the map. Each marker is painted the first time
// the map asks for it (its missing-image resolver), at its final size and at the screen's pixel density, so the
// map shows it 1:1: crisp, anti-aliased by the canvas. (Painting bigger and letting the map scale it
// down aliased badly on 1× screens.) Ids are `outside-marker-<shape>-<rrggbb>-<size × 10>` (markerImageId in
// @outside/map-styles); MapView builds them from each feature's own style or its collection's. The shapes
// are in @outside/map-styles too, painted by collections/markerIcons.tsx.
import { MARKER_PREFIX, MARKER_SIZE, parseMarkerImageId } from "@outside/map-styles";
import type { Map as MapLibreMap } from "maplibre-gl";
import { paintMarker } from "../collections/markerIcons";

export { MARKER_PREFIX, NOTE_MARKER } from "@outside/map-styles";

/** Device pixels per CSS pixel, at least 1 (and whole, so edges land on pixels). */
const density = () => Math.max(1, Math.ceil(window.devicePixelRatio || 1));

/** The image for `outside-marker-<shape>-<rrggbb>-<size×10>`, or null for an id that isn't ours. */
function drawMarker(id: string, ratio: number): ImageData | null {
  const m = parseMarkerImageId(id);
  if (!m) return null;
  const px = Math.round(MARKER_SIZE * m.size * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  paintMarker(ctx, m.shape, m.color, px);
  return ctx.getImageData(0, 0, px, px);
}

/**
 * Paint marker images as the map asks for them (also after a theme change drops them). This has to be
 * MapLibre's missing-image resolver: since 6.x a `styleimagemissing` listener can't supply the image
 * for the request that's waiting for it, so markers only showed up after a later redraw.
 */
export function registerMarkerImages(map: MapLibreMap): void {
  map.setMissingStyleImageResolver((id) => {
    if (!id.startsWith(MARKER_PREFIX) || map.hasImage(id)) return;
    const ratio = density();
    const img = drawMarker(id, ratio);
    if (img) map.addImage(id, img, { pixelRatio: ratio });
  });
}
