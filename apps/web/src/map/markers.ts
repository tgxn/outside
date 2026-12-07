// Marker shapes drawn once on a canvas and registered with MapLibre as SDF images, so one image can
// be tinted any colour (icon-color) and scaled (icon-size).
import { MARKER_ICONS, type MarkerIcon } from "@outside/shared";
import type { Map as MapLibreMap } from "maplibre-gl";

const PX = 48; // drawn at 2× for a 24 px marker

/** Text stand-ins for the marker shapes, for menus and pickers. */
export const ICON_GLYPH: Record<MarkerIcon, string> = {
  dot: "●",
  star: "★",
  pin: "📍",
  heart: "♥",
  flag: "⚑",
  square: "■",
};

/** Notes draw as a small speech bubble unless they (or their custom map) pick a marker. */
export const NOTE_MARKER = "note";
type Shape = MarkerIcon | typeof NOTE_MARKER;

function draw(ctx: CanvasRenderingContext2D, icon: Shape): void {
  const c = PX / 2;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  switch (icon) {
    case "dot":
      ctx.arc(c, c, PX * 0.3, 0, Math.PI * 2);
      break;
    case "square":
      ctx.rect(PX * 0.22, PX * 0.22, PX * 0.56, PX * 0.56);
      break;
    case "star": {
      const outer = PX * 0.46;
      const inner = outer * 0.45;
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        ctx.lineTo(c + r * Math.cos(a), c + r * Math.sin(a) + PX * 0.04);
      }
      ctx.closePath();
      break;
    }
    case "heart": {
      const s = PX * 0.42;
      ctx.moveTo(c, c + s * 0.85);
      ctx.bezierCurveTo(c - s * 1.3, c - s * 0.1, c - s * 0.55, c - s * 0.95, c, c - s * 0.35);
      ctx.bezierCurveTo(c + s * 0.55, c - s * 0.95, c + s * 1.3, c - s * 0.1, c, c + s * 0.85);
      break;
    }
    case "pin": {
      const r = PX * 0.24;
      ctx.arc(c, PX * 0.34, r, Math.PI * 0.85, Math.PI * 0.15);
      ctx.lineTo(c, PX * 0.92);
      ctx.closePath();
      break;
    }
    case "note": {
      const l = PX * 0.18;
      const r = PX * 0.82;
      const t = PX * 0.2;
      const b = PX * 0.66;
      ctx.roundRect(l, t, r - l, b - t, PX * 0.08);
      ctx.moveTo(PX * 0.34, b - 1);
      ctx.lineTo(PX * 0.3, PX * 0.84);
      ctx.lineTo(PX * 0.52, b - 1);
      ctx.closePath();
      break;
    }
    case "flag":
      ctx.rect(PX * 0.26, PX * 0.14, PX * 0.07, PX * 0.74);
      ctx.moveTo(PX * 0.33, PX * 0.14);
      ctx.lineTo(PX * 0.8, PX * 0.3);
      ctx.lineTo(PX * 0.33, PX * 0.46);
      ctx.closePath();
      break;
  }
  ctx.fill();
}

/** Marker images are `outside-marker-<shape>`. */
export const MARKER_PREFIX = "outside-marker-";
export const markerImage = (icon: Shape): string => `${MARKER_PREFIX}${icon}`;

/** Add any marker images the style is missing (styles drop images when the theme changes). */
export function addMarkerImages(map: MapLibreMap): void {
  for (const icon of [...MARKER_ICONS, NOTE_MARKER] as Shape[]) {
    const id = markerImage(icon);
    if (map.hasImage(id)) continue;
    const canvas = document.createElement("canvas");
    canvas.width = PX;
    canvas.height = PX;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    draw(ctx, icon);
    map.addImage(id, ctx.getImageData(0, 0, PX, PX), { sdf: true, pixelRatio: 2 });
  }
}
