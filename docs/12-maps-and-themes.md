# 12: Maps & themes

The web and mobile apps both use **MapLibre** (`maplibre-gl` through `react-map-gl` on web, `@maplibre/maplibre-react-native` on mobile) with **OpenStreetMap** data. Both read the same style JSON from **`@outside/map-styles`**, so the themes look the same on both platforms ([ADR 0011](adr/0011-maplibre-osm-themes.md)).

## Base themes

| Theme            | Source                                                             | Character                                                                                                  |
| ---------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **OSM Standard** | Raster tiles from `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | The familiar OSM look                                                                                      |
| **Light**        | Vector, OpenMapTiles schema                                        | Clean, light, our own palette                                                                              |
| **Dark**         | Vector, OpenMapTiles schema                                        | Dark base. Tracks and heatmaps stand out                                                                   |
| **Muted**        | Vector, OpenMapTiles schema                                        | Low-contrast greys, labels de-emphasised. Designed as a backdrop for data (multi-year lines, fog, heatmap) |

- **Which theme is shown:** the map follows the colour scheme (the system's, or the web app's own toggle). Each scheme has its own theme, **Light** in light mode and **Dark** in dark mode by default (`DEFAULT_THEMES`). People can pick any of the four for each scheme: on the web in the user menu → **Appearance** (stored in the browser), and on the phone in **Settings → Map** (stored on the phone).
- **Vector tile source (default):** **OpenFreeMap**, free with no API key, serving OSM-derived vector tiles in the OpenMapTiles schema. Our three vector themes are our own style JSON pointing at that source. Glyphs (fonts) and sprites come from the same host by default. **Verify** the current OpenFreeMap TileJSON, glyph and sprite URLs at scaffold time.
- **Configurable:** the server exposes `GET /api/v1/map-config` → `{ vectorTileJson, glyphs, sprite, rasterOsm }` from env, with OpenFreeMap as the default. The style builders substitute these values. Switching later to self-hosted tiles (Protomaps PMTiles or an OpenMapTiles extract served by the server, see [15](15-build-order.md#ideas)) is then a config change.

## OSM tile usage policy

`tile.openstreetmap.org` is a donated, rate-limited service. To stay within its [usage policy](https://operations.osmfoundation.org/policies/tiles/):

- Send an identifying **User-Agent** from the mobile app (`Outside/<version> (personal, self-hosted)`). On web, the browser sends a Referer.
- **No bulk prefetching or offline downloads** of OSM Standard raster tiles. Offline map regions on mobile, if added, must use a vector source that allows it (self-hosted).
- Respect cache headers. MapLibre's ambient cache is fine.
- Show attribution: "© OpenStreetMap contributors" on all themes. Vector themes also credit OpenMapTiles and OpenFreeMap.

Personal use at household scale is well within the policy.

## `@outside/map-styles` package

```
packages/map-styles/src/
  config.ts                # MapConfig + DEFAULT_MAP_CONFIG (OpenFreeMap + tile.openstreetmap.org)
  palette.ts               # colour tokens per theme: LIGHT, DARK, MUTED, OSM_RASTER (base layers + overlay tokens)
  vector.ts                # ONE OpenMapTiles-schema layer builder: buildVectorStyle(name, palette, config)
  overlays.ts              # paint helpers for Outside data layers (track line/casing, points, live, flag colours)
  index.ts                 # THEMES, buildStyle(themeId, config), OSM Standard raster style
test/styles.test.ts        # every theme passes MapLibre's validateStyleMin; vector themes share one layer list
```

- **Light, Dark and Muted are the same layer list with different palettes.** They can't drift apart structurally, and a new vector theme is just a new palette.
- `buildStyle` is a pure function used by both apps. Mobile passes the resulting object to `MapView`'s `mapStyle` as a JSON string. Web passes it to `<Map mapStyle>`.
- Every theme's palette also carries overlay tokens (halo, fog, accent), so overlays adapt per theme.
- To experiment with a look in **Maputnik**, export a built style (`JSON.stringify(buildStyle("muted", DEFAULT_MAP_CONFIG))`), tweak it, then copy the colours you like back into `palette.ts`.

## Overlay styles

`overlays.ts` exports builders for every Outside layer kind ([11](11-web-frontend.md#map-layer-registry)) so the two platforms match:

| Overlay            | Style notes                                                                                                                                                                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Track lines        | A thin opaque long-dash line (1 → 3 px with zoom), so recorded tracks never look like a solid line from a collection or a dotted trip. Track colour, or a time gradient (`line-gradient`, needs `lineMetrics: true`). A gap part is drawn dashed and faint |
| Raw points / flags | Small circles. Flag palette: kept = track colour, `low_accuracy` = amber, `spike` = magenta, `impossible_speed` = red, `stay_collapsed` = grey                                                                                                             |
| Stays              | Circle sized by duration, outlined, with a place label when matched                                                                                                                                                                                        |
| Playback           | Marker with a heading arrow, plus a fading trail                                                                                                                                                                                                           |
| Places / notes     | Symbol layers with category icons from the sprite. Polygons as translucent fill + outline                                                                                                                                                                  |
| Heatmap            | Sequential ramp per theme (dark-friendly on Dark and Muted)                                                                                                                                                                                                |
| Fog                | Fill colour = the theme's "fog" token (≈ 60–75% opacity), slightly blurred outline                                                                                                                                                                         |

## Markers

Collections' places and notes are drawn like Google My Maps markers (`apps/web/src/map/markerIcons.tsx`): a coloured disc with a white symbol, a teardrop pin, a dot or a rounded square, each with a slightly darker rim and a soft shadow (no white outline). The same shapes are painted into map images (`markers.ts`, through MapLibre's missing-image resolver, at the screen's pixel density and the marker's final size so they show 1:1) and drawn as SVG in pickers and lists. The symbols are [Material Icons](https://github.com/google/material-design-icons) by Google, used under the Apache License 2.0 (all but "info"). The list of markers is `MARKER_ICONS` in `@outside/shared`. Maps are flat (`map/flat.ts`): no pitch.

## Adding a theme

1. Copy `muted.json` as a starting point, then edit in Maputnik against the OpenFreeMap source.
2. Add palette tokens in `palette.ts`.
3. Register it in `index.ts`. It then appears in both apps' theme switcher.
