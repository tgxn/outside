import type { StyleSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { MapConfig } from "./config";
import { DARK, LIGHT, MUTED, OSM_RASTER, type Palette } from "./palette";
import { buildVectorStyle } from "./vector";

export * from "./config";
export * from "./markers";
export {
  encodePng,
  HEADING_ARROW_SIZE,
  headingArrowDataUri,
  markerDataUri,
  markerPixels,
  rasterizeHeadingArrow,
  rasterizeMarker,
} from "./markerRaster";
export * from "./overlays";
export type { Palette } from "./palette";

export type ThemeId = "osm" | "light" | "dark" | "muted";

export interface ThemeInfo {
  id: ThemeId;
  label: string;
  palette: Palette;
}

export const THEMES: readonly ThemeInfo[] = [
  { id: "osm", label: "OSM Standard", palette: OSM_RASTER },
  { id: "light", label: "Light", palette: LIGHT },
  { id: "dark", label: "Dark", palette: DARK },
  { id: "muted", label: "Muted", palette: MUTED },
];

/** The UI colour scheme (system, or the web's own toggle). Each has its own map theme. */
export type ColorScheme = "light" | "dark";

/** The map theme each colour scheme uses until the user picks another. */
export const DEFAULT_THEMES: Readonly<Record<ColorScheme, ThemeId>> = { light: "light", dark: "dark" };

export const isThemeId = (v: unknown): v is ThemeId => THEMES.some((t) => t.id === v);

/** Short label for tight controls. */
export const themeShortLabel = (t: ThemeInfo): string => (t.id === "osm" ? "OSM" : t.label);

export function themeInfo(id: ThemeId): ThemeInfo {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}

export const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors';

function buildOsmRasterStyle(cfg: MapConfig): StyleSpecification {
  return {
    version: 8,
    name: "OSM Standard",
    glyphs: cfg.glyphs,
    sources: {
      osm: { type: "raster", tiles: [cfg.rasterOsm], tileSize: 256, maxzoom: 19, attribution: OSM_ATTRIBUTION },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": OSM_RASTER.background } },
      { id: "osm", type: "raster", source: "osm" },
    ],
  };
}

/** Build a complete MapLibre style for a theme. Pure; used by web and mobile alike. */
export function buildStyle(theme: ThemeId, cfg: MapConfig): StyleSpecification {
  switch (theme) {
    case "osm":
      return buildOsmRasterStyle(cfg);
    case "light":
      return buildVectorStyle("Outside Light", LIGHT, cfg);
    case "dark":
      return buildVectorStyle("Outside Dark", DARK, cfg);
    case "muted":
      return buildVectorStyle("Outside Muted", MUTED, cfg);
  }
}
