// Marker icons (docs/adr/0018-tracks-and-collections.md), in the style of Google My Maps. The shapes, symbols
// and rim colour are @outside/map-styles' (markers.ts), shared with the phone; this paints them onto the map's
// canvas images (markers.ts in map/) and draws them as SVG in pickers and lists (MarkerBadge), so both match.
import {
  GLYPH_OFFSET,
  GLYPH_SCALE,
  MARKER_GLYPHS,
  MARKER_RIM_WIDTH,
  MARKER_SHADOW,
  type MarkerShape,
  markerOutline,
  markerRim,
  PIN_HOLE,
} from "@outside/map-styles";
import type { MarkerIcon } from "@outside/shared";

export { NOTE_MARKER } from "@outside/map-styles";
export type Shape = MarkerShape;

/** What each marker is called in pickers. */
export const MARKER_LABELS: Record<MarkerIcon, string> = {
  dot: "Dot",
  pin: "Pin",
  star: "Star",
  heart: "Heart",
  flag: "Flag",
  home: "Home",
  work: "Work",
  bed: "Stay",
  food: "Food",
  cafe: "Café",
  bar: "Bar",
  shop: "Shop",
  walk: "Walk",
  mountain: "Mountain",
  tree: "Nature",
  camera: "View",
  museum: "Museum",
  plane: "Airport",
  train: "Station",
  car: "Car",
  parking: "Parking",
  hospital: "Hospital",
  info: "Info",
  question: "Question",
  square: "Square",
};

/** Paint a marker into a canvas square of `size` pixels (24 logical units across). */
export function paintMarker(ctx: CanvasRenderingContext2D, shape: Shape, color: string, size: number): void {
  const u = size / 24;
  const outline = new Path2D(markerOutline(shape));
  ctx.save();
  ctx.scale(u, u);
  // Body with a soft shadow below it, then a thin darker rim.
  ctx.save();
  ctx.shadowColor = `rgba(0, 0, 0, ${MARKER_SHADOW.alpha})`;
  ctx.shadowBlur = MARKER_SHADOW.blur * u;
  ctx.shadowOffsetY = MARKER_SHADOW.offsetY * u;
  ctx.fillStyle = color;
  ctx.fill(outline);
  ctx.restore();
  ctx.lineWidth = MARKER_RIM_WIDTH;
  ctx.strokeStyle = markerRim(color);
  ctx.stroke(outline);
  ctx.fillStyle = "#ffffff";
  if (shape === "pin") ctx.fill(new Path2D(PIN_HOLE));
  const glyph = MARKER_GLYPHS[shape];
  if (glyph) {
    ctx.translate(GLYPH_OFFSET, GLYPH_OFFSET);
    ctx.scale(GLYPH_SCALE, GLYPH_SCALE);
    ctx.fill(new Path2D(glyph));
  }
  ctx.restore();
}

/** The same marker as SVG, for pickers, lists and chips. */
export function MarkerBadge({
  icon,
  color,
  size = 18,
  faded = false,
}: {
  icon: Shape | null;
  color: string;
  size?: number;
  faded?: boolean;
}) {
  const shape: Shape = icon ?? "dot";
  const glyph = MARKER_GLYPHS[shape];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ flexShrink: 0, display: "block", opacity: faded ? 0.55 : 1 }}>
      <path d={markerOutline(shape)} fill={color} stroke={markerRim(color)} strokeWidth={MARKER_RIM_WIDTH} />
      {shape === "pin" && <path d={PIN_HOLE} fill="#fff" />}
      {glyph && shape !== "pin" && (
        <path d={glyph} fill="#fff" transform={`translate(${GLYPH_OFFSET} ${GLYPH_OFFSET}) scale(${GLYPH_SCALE})`} />
      )}
    </svg>
  );
}
