// Paint helpers for Outside data layers, shared by web and mobile (docs/12-maps-and-themes.md#overlay-styles).
import type { Palette } from "./palette";

/** Point colours by processing flag (used once processing exists). */
export const FLAG_COLORS: Record<string, string> = {
  kept: "#868e96",
  low_accuracy: "#f59f00",
  spike: "#d6336c",
  impossible_speed: "#e03131",
  stay_collapsed: "#adb5bd",
};

/** A colour or a data-driven expression (e.g. `["get", "color"]`). */
type ColorValue = string | readonly unknown[];

/**
 * Recorded tracks: a thin, fully opaque long-dash line, so they never look like a solid line from a
 * collection (My Maps routes are plain 3 px lines) or a trip (round dots). Dash lengths are in line
 * widths, and round caps eat half a width into each gap: 3 on, 2.5 off reads as long
 * dashes with a clear ~1.5-width gap.
 */
export function trackLinePaint(color: ColorValue) {
  return {
    "line-color": color,
    "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1, 12, 1.8, 18, 3],
    "line-opacity": 1,
    "line-dasharray": [3, 2.5],
  } as const;
}

export function trackLineCasingPaint(palette: Palette) {
  return {
    "line-color": palette.dark ? "#000000" : "#ffffff",
    "line-width": ["interpolate", ["linear"], ["zoom"], 4, 3, 12, 5.5, 18, 8],
    "line-opacity": 0.55,
  } as const;
}

/**
 * Individual fixes, drawn *beneath* the track line: dense points (a phone logs every few metres)
 * would otherwise hide the line. They peek out as beads only when zoomed right in.
 */
export function trackPointPaint(color: string, palette: Palette) {
  return {
    "circle-color": color,
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 1, 18, 4.5],
    "circle-stroke-color": palette.liveHalo,
    "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 16.5, 0, 18, 1],
    "circle-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 15, 1],
    "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 15, 1],
  } as const;
}

export function livePointPaint(color: string, palette: Palette) {
  return {
    "circle-color": color,
    "circle-radius": 7,
    "circle-stroke-color": palette.liveHalo,
    "circle-stroke-width": 3,
  } as const;
}
