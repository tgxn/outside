# ADR 0011: MapLibre + OSM + shared themes

- **Status:** accepted
- **Date:** 2026-12-01

## Context

You've mainly used OpenStreetMap and want OSM tiles plus a few custom themes that look the same on web and mobile. Data overlays (multi-year lines, heatmap, fog) need a base map that doesn't fight them.

## Decision

- **MapLibre** on both platforms (`maplibre-gl` + `react-map-gl`; `@maplibre/maplibre-react-native`). Both use the MapLibre style spec, so one style works everywhere.
- **Base themes:**
  - **OSM Standard:** raster `tile.openstreetmap.org`, used within the OSM tile usage policy.
  - **Light, Dark, Muted:** our own vector styles over OSM-derived OpenMapTiles-schema tiles, served by **OpenFreeMap** by default (free, no key). The URLs are configurable through `/api/v1/map-config`, so self-hosting later is a config change.
- **`@outside/map-styles`** holds the `buildStyle()` function (one OpenMapTiles layer list plus a palette per theme, built in code), the palette tokens and the shared track paint, used by web and mobile.

## Alternatives considered

- **Leaflet + raster only:** simple, but raster tiles can't be re-themed, and Leaflet doesn't run on mobile natively.
- **Google Maps / Mapbox:** API keys, cost and licensing. You prefer OSM.
- **react-native-maps:** Google or Apple base maps only, no shared style spec with the web.

## Consequences

- Consistent look and behaviour across platforms. Themes are edited once, for example in Maputnik.
- Depends on OpenFreeMap's availability until tiles are self-hosted. Offline map regions on mobile need self-hosted vector tiles, because OSM's policy forbids bulk downloading of its raster tiles.
- Attribution must be shown on every theme.
