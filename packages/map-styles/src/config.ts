/** Tile/glyph endpoints, served by GET /api/v1/map-config (overridable via server env). */
export interface MapConfig {
  vectorTileJson: string;
  glyphs: string;
  sprite: string;
  rasterOsm: string;
}

/** OpenFreeMap (OSM-derived OpenMapTiles schema) + tile.openstreetmap.org. Verified 2026-12-01. */
export const DEFAULT_MAP_CONFIG: MapConfig = {
  vectorTileJson: "https://tiles.openfreemap.org/planet",
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sprite: "https://tiles.openfreemap.org/sprites/ofm_f384/ofm",
  rasterOsm: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
};
