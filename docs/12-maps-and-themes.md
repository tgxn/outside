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
- **Vector tile source (default):** **OpenFreeMap**, free with no API key, serving OSM-derived vector tiles in the OpenMapTiles schema. Our three vector themes are built in code (one OpenMapTiles layer list in `vector.ts`, a palette each) pointing at that source. Glyphs (fonts) and sprites come from the same host by default. The defaults are in `config.ts` (`DEFAULT_MAP_CONFIG`).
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
  markers.ts               # marker shapes and symbols, image ids, sizes by zoom, collection colours, what's on by default
  markerRaster.ts          # markers (and the phone's heading wedge) as PNGs without a canvas: rasteriser + PNG encoder, pure TS
  index.ts                 # THEMES, buildStyle(themeId, config), OSM Standard raster style
test/styles.test.ts        # every theme passes MapLibre's validateStyleMin; vector themes share one layer list
test/markers.test.ts       # marker ids, default collections, every path parses, PNGs decode
```

- **Light, Dark and Muted are the same layer list with different palettes.** They can't drift apart structurally, and a new vector theme is just a new palette.
- `buildStyle` is a pure function used by both apps. Mobile passes the resulting object to `MapView`'s `mapStyle` as a JSON string. Web passes it to `<Map mapStyle>`.
- Every theme's palette also carries overlay tokens (halo, fog, accent), so overlays adapt per theme.
- To experiment with a look in **Maputnik**, export a built style (`JSON.stringify(buildStyle("muted", DEFAULT_MAP_CONFIG))`), tweak it, then copy the colours you like back into `palette.ts`.

## Overlay styles

`overlays.ts` holds the paint both apps share for tracks: `trackLinePaint` (a thin opaque long-dash line, 1 → 3 px with zoom, so a recorded track never looks like a collection's solid line or a dotted trip), its casing, track points and the live dot. The web builds the rest itself ([11](11-web-frontend.md#how-layers-are-drawn)):

| Overlay            | Style notes                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Track colouring    | By speed (10 km/h bands, magenta over 120, capped at 200), elevation (the view's own range) or activity, with legends; stretches with no value are grey                  |
| Collections        | Places and notes as markers (below); lines and areas in the collection's colour, or each item's own style                                                                |
| Visits & trips     | Ringed stays and dotted trips, in the track's colour (or the trip's mode's, when colouring by activity)                                                                  |
| Processing editor  | Raw points coloured by what the pipeline did with them (kept, in a stay, or the flag that dropped them: `processing/flags.ts`), the preview line, the active line dashed |
| Playback (planned) | Marker with a heading arrow, plus a fading trail                                                                                                                         |
| Heatmap (planned)  | Sequential ramp per theme (dark-friendly on Dark and Muted)                                                                                                              |
| Fog (planned)      | Fill colour = the theme's "fog" token (≈ 60–75% opacity), slightly blurred outline                                                                                       |

## Markers

Collections' places and notes are drawn like Google My Maps markers: a coloured disc with a white symbol, a teardrop pin, a dot or a rounded square, each with a slightly darker rim and a soft shadow (no white outline). The shapes, symbols, rim, shadow, image ids (`outside-marker-<shape>-<rrggbb>-<size × 10>`), sizes by zoom and collection colours live in `@outside/map-styles` (`markers.ts`), so the web and the phone draw the same markers:

- **Web:** `apps/web/src/collections/markerIcons.tsx` paints them onto a canvas for map images (`map/markers.ts`, through MapLibre's missing-image resolver, at the screen's pixel density and the marker's final size so they show 1:1) and draws them as SVG in pickers and lists.
- **Phone:** React Native has no canvas, so `markerRaster.ts` rasterises the same paths the same way (non-zero fill, miter-joined rim, shadow as three box blurs like Skia's) into a PNG, which the Map tab hands to MapLibre's `<Images>` as a `data:` URI at the screen's pixel ratio (`apps/mobile/src/markerImages.ts`: each image is drawn once per run, a few per frame). Which items show and with what marker is `apps/mobile/src/lib/mapMarkers.ts`, the web's rules: an item's own style, else its collection's; My places and lists of favourites on until you pick others; an item in two shown collections drawn by the first.

The symbols are [Material Icons](https://github.com/google/material-design-icons) by Google, used under the Apache License 2.0 (all but "info"). The list of markers is `MARKER_ICONS` in `@outside/shared`. Maps are flat (`FLAT_MAP` in `map/maplibre.ts`): no pitch.

## Adding a theme

1. Add a palette in `palette.ts` (start from an existing one; to try colours out, export a built style to Maputnik as above).
2. Register it in `index.ts`. It then appears in both apps' theme switcher.
