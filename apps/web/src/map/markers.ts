// Marker images for collections' places and notes on the map. Each marker is painted the first time
// the map asks for it (its missing-image resolver), at its final size and at the screen's pixel density, so the
// map shows it 1:1: crisp, anti-aliased by the canvas. (Painting bigger and letting the map scale it
// down aliased badly on 1× screens.) Ids are `outside-marker-<shape>-<rrggbb>-<size × 10>`; MapView
// builds them from each feature's own style or its collection's. The shapes are in markerIcons.tsx.
import { MARKER_ICONS } from "@outside/shared";
import type { Map as MapLibreMap } from "maplibre-gl";
import { NOTE_MARKER, paintMarker, type Shape } from "../collections/markerIcons";

export { NOTE_MARKER } from "../collections/markerIcons";

/** Logical size of a marker at size 1 (the disc is 20/24 of it, so about 17 px across). */
const SIZE = 21;
const SHAPES: readonly string[] = [...MARKER_ICONS, NOTE_MARKER];

export const MARKER_PREFIX = "outside-marker-";

/** Device pixels per CSS pixel, at least 1 (and whole, so edges land on pixels). */
const density = () => Math.max(1, Math.ceil(window.devicePixelRatio || 1));

/** The image for `outside-marker-<shape>-<rrggbb>-<size×10>`, or null for an id that isn't ours. */
function drawMarker(id: string, ratio: number): ImageData | null {
  const m = new RegExp(`^${MARKER_PREFIX}([a-z]+)-([0-9a-f]{6})-(\\d+)$`).exec(id);
  if (!m || !SHAPES.includes(m[1]!)) return null;
  const size = Math.min(Math.max(Number(m[3]) / 10, 0.3), 3);
  const px = Math.round(SIZE * size * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  paintMarker(ctx, m[1] as Shape, `#${m[2]}`, px);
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
