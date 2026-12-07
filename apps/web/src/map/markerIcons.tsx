// Marker icons (docs/adr/0018-tracks-and-collections.md), in the style of Google My Maps: a coloured disc
// with a white symbol, a teardrop pin, or a plain dot, each with a slightly darker rim and a soft shadow
// (no white outline). The same shapes are painted onto the map's canvas images (markers.ts) and drawn
// as SVG in pickers and lists (MarkerBadge), so both always match.
//
// The symbols are Material Icons by Google (https://github.com/google/material-design-icons), used
// under the Apache License 2.0: each is the icon's 24×24 SVG path (all but "info", which is ours).
import type { MarkerIcon } from "@outside/shared";

/** Notes draw as a speech bubble unless they (or their collection) pick a marker. */
export const NOTE_MARKER = "note";
export type Shape = MarkerIcon | typeof NOTE_MARKER;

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

/** Material Icons' 24×24 paths, drawn white inside the disc. */
const GLYPHS: Partial<Record<Shape, string>> = {
  star: "M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z",
  heart:
    "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z",
  flag: "M14.4 6L14 4H5v17h2v-7h5.6l.4 2h7V6z",
  home: "M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z",
  work: "M20 6h-4V4c0-1.11-.89-2-2-2h-4c-1.11 0-2 .89-2 2v2H4c-1.11 0-1.99.89-1.99 2L2 19c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2zm-6 0h-4V4h4v2z",
  bed: "M7 13c1.66 0 3-1.34 3-3S8.66 7 7 7s-3 1.34-3 3 1.34 3 3 3zm12-6h-8v7H3V5H1v15h2v-3h18v3h2v-9c0-2.21-1.79-4-4-4z",
  food: "M11 9H9V2H7v7H5V2H3v7c0 2.12 1.66 3.84 3.75 3.97V22h2.5v-9.03C11.34 12.84 13 11.12 13 9V2h-2v7zm5-3v8h2.5v8H21V2c-2.76 0-5 2.24-5 4z",
  cafe: "M20 3H4v10c0 2.21 1.79 4 4 4h6c2.21 0 4-1.79 4-4v-3h2c1.11 0 2-.89 2-2V5c0-1.11-.89-2-2-2zm0 5h-2V5h2v3zM4 19h16v2H4z",
  bar: "M21 5V3H3v2l8 9v5H6v2h12v-2h-5v-5l8-9zM7.43 7L5.66 5h12.69l-1.78 2H7.43z",
  shop: "M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zM1 2v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.14 0-.25-.11-.25-.25l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49c.08-.14.12-.31.12-.48 0-.55-.45-1-1-1H5.21l-.94-2H1zm16 16c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2z",
  walk: "M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9L7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7",
  mountain: "M14 6l-3.75 5 2.85 3.8-1.6 1.2C9.81 13.75 7 10 7 10l-6 8h22L14 6z",
  tree: "M13 16.12c3.47-.41 6.17-3.36 6.17-6.95 0-3.87-3.13-7-7-7s-7 3.13-7 7c0 3.47 2.52 6.34 5.83 6.89V20H5v2h14v-2h-6v-3.88z",
  camera:
    "M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM9 2L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z",
  museum: "M4 10v7h3v-7H4zm6 0v7h3v-7h-3zM2 22h19v-3H2v3zm14-12v7h3v-7h-3zm-4.5-9L2 6v2h19V6l-9.5-5z",
  plane:
    "M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z",
  train:
    "M12 2c-4 0-8 .5-8 4v9.5C4 17.43 5.57 19 7.5 19L6 20.5v.5h2.23l2-2H14l2 2h2v-.5L16.5 19c1.93 0 3.5-1.57 3.5-3.5V6c0-3.5-3.58-4-8-4zM7.5 17c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm3.5-7H6V6h5v4zm2 0V6h5v4h-5zm3.5 7c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z",
  car: "M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z",
  parking: "M13 3H6v18h4v-6h3c3.31 0 6-2.69 6-6s-2.69-6-6-6zm.2 8H10V7h3.2c1.1 0 2 .9 2 2s-.9 2-2 2z",
  hospital:
    "M19 3H5c-1.1 0-1.99.9-1.99 2L3 19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-1 11h-4v4h-4v-4H6v-4h4V6h4v4h4v4z",
  // Material's "i" is tiny inside a disc; this one is drawn to fill it like the others.
  info: "M10.4 9.5h3.2V21h-3.2zM12 2.6a2.1 2.1 0 1 1 0 4.2a2.1 2.1 0 0 1 0-4.2z",
  question:
    "M11.07 12.85c.77-1.39 2.25-2.21 3.11-3.44.91-1.29.4-3.7-2.18-3.7-1.69 0-2.52 1.28-2.87 2.34L6.54 6.96C7.25 4.83 9.18 3 11.99 3c2.35 0 3.96 1.07 4.78 2.41.7 1.15 1.11 3.3.03 4.9-1.2 1.77-2.35 2.31-2.97 3.45-.25.46-.35.76-.35 2.24h-2.89c-.01-.78-.13-2.05.48-3.15zM14 20c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2z",
  note: "M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z",
};

// Outlines on a 24×24 grid. The disc leaves room for the shadow; the pin stands on its point.
const DISC = "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20z";
const DOT = "M12 6.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11z";
const SQUARE = "M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z";
const PIN = "M12 23.2C9 19.4 4.5 14.6 4.5 9.4a7.5 7.5 0 0 1 15 0c0 5.2-4.5 10-7.5 13.8z";
const PIN_HOLE = "M12 6.6a2.8 2.8 0 1 0 0 5.6a2.8 2.8 0 1 0 0-5.6z";

/** Where the marker stands: pins on their point, everything else centred on it. */
export const markerAnchor = (shape: string): "bottom" | "center" => (shape === "pin" ? "bottom" : "center");

function outlineOf(shape: Shape): string {
  return shape === "pin" ? PIN : shape === "dot" ? DOT : shape === "square" ? SQUARE : DISC;
}

/** The rim: the colour a little darker, so a marker stands out against a road or park of its own colour. */
export function rimOf(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) =>
    Math.round(v * 0.72)
      .toString(16)
      .padStart(2, "0");
  return `#${f((n >> 16) & 255)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

/** The symbol is 15 of the disc's 20 units, centred (Material's 24-unit icon scaled down). */
const GLYPH_SCALE = 15 / 24;
const GLYPH_OFFSET = (24 - 24 * GLYPH_SCALE) / 2;

/** Paint a marker into a canvas square of `size` pixels (24 logical units across). */
export function paintMarker(ctx: CanvasRenderingContext2D, shape: Shape, color: string, size: number): void {
  const u = size / 24;
  const outline = new Path2D(outlineOf(shape));
  ctx.save();
  ctx.scale(u, u);
  // Body with a soft shadow below it, then a thin darker rim.
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 1.6 * u;
  ctx.shadowOffsetY = 0.8 * u;
  ctx.fillStyle = color;
  ctx.fill(outline);
  ctx.restore();
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = rimOf(color);
  ctx.stroke(outline);
  ctx.fillStyle = "#ffffff";
  if (shape === "pin") ctx.fill(new Path2D(PIN_HOLE));
  const glyph = GLYPHS[shape];
  if (glyph && shape !== "dot" && shape !== "pin" && shape !== "square") {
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
  const glyph = GLYPHS[shape];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ flexShrink: 0, display: "block", opacity: faded ? 0.55 : 1 }}>
      <path d={outlineOf(shape)} fill={color} stroke={rimOf(color)} strokeWidth={0.9} />
      {shape === "pin" && <path d={PIN_HOLE} fill="#fff" />}
      {glyph && shape !== "pin" && (
        <path d={glyph} fill="#fff" transform={`translate(${GLYPH_OFFSET} ${GLYPH_OFFSET}) scale(${GLYPH_SCALE})`} />
      )}
    </svg>
  );
}
