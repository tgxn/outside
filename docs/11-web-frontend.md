# 11: Web frontend

React + Vite + React Router + TanStack Query + Mantine, with MapLibre through `react-map-gl`. In production, Express serves the built app from the same origin, so there are no CORS issues and the session cookie just works.

## Pages

| Route             | Purpose                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/setup`          | First-run admin creation (only while no users exist)                                                                                                                                                                                                                                                                                                                       |
| `/login`          |                                                                                                                                                                                                                                                                                                                                                                            |
| `/map` (home)     | Main map. See below                                                                                                                                                                                                                                                                                                                                                        |
| `/timeline/:date` | Day timeline ([10](10-timeline-and-playback.md#day-timeline-view-timelinedate-and-the-mobile-day-sheet))                                                                                                                                                                                                                                                                   |
| `/tracks`         | Your tracks and shared tracks: colour, source (owning device, or import/manual), stats, access, HA publish toggle. **Edit & share**: rename (renames the device too), recolour, and share with other users (`read` or `write`). Delete warns that the track's device goes too. Tracks are created by devices and imports, not by hand                                      |
| `/tracks/:id`     | Tabs: **Overview** (stats, calendar) · **Processing** (editor, [09](09-processing.md#processing-editor-web-track-detail--processing)) · **Versions** (list, activate, re-run) · **Overrides** · **Sharing** · **Danger zone** (delete range, delete track)                                                                                                                 |
| `/activities`     | Recorded activities: filter by sport, track and date. Opening one shows it on the map, in playback and with a stats card. Metric charts come later                                                                                                                                                                                                                         |
| `/places`         | Places table plus a map. Tags and tag groups manager. Suggestions (frequent unmatched stays) → "Create place"                                                                                                                                                                                                                                                              |
| `/notes`          | Notes list plus a map                                                                                                                                                                                                                                                                                                                                                      |
| `/layers`         | Overlay layers: upload GeoJSON, KML or GPX as a layer, edit style (colour, opacity, line width, fill), toggle visibility                                                                                                                                                                                                                                                   |
| `/imports`        | Import flow and history ([08](08-importers.md#imports-ui-web-imports))                                                                                                                                                                                                                                                                                                     |
| `/devices`        | Your devices: state (waiting for phone / active / revoked), its track, last seen, battery, queue (unsent, oldest), health checklist state, config editor (modes, upload policy). **Add device**: creates the device and its track, then shows the pairing QR. **Pair phone / Re-pair**: fresh code for the same device and track. Rename, revoke, delete (keeps the track) |
| `/admin`          | Users: create, role, `can_upload`, disable, reset password. All devices (read-only overview)                                                                                                                                                                                                                                                                               |
| `/settings`       | Profile, password, timezone, integrations (admin: Home Assistant, MQTT)                                                                                                                                                                                                                                                                                                    |

## `/map` layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ [time picker: mode ▾ | range | calendar strip ................... ]  │
├──────────────┬───────────────────────────────────────┬───────────────┤
│ Layers panel │                                       │ Inspector     │
│ ▸ Tracks     │                 MAP                   │ (selected     │
│   ☑ Pixel 8  │                                       │  point/stay/  │
│     ◦ line ◦ raw ◦ flags ◦ stays                     │  place/note/  │
│   ☑ Google   │                                       │  feature)     │
│ ▸ Places     │                                       │               │
│ ▸ Notes      │                                       │               │
│ ▸ Overlays   │                                       │               │
│ ▸ Heatmap    │                                       │               │
│ ▸ Fog of war │                                       │               │
│ Theme: Dark ▾│                                       │               │
├──────────────┴───────────────────────────────────────┴───────────────┤
│ [▶︎ playback: speed | scrubber | skip gaps | follow ]  histogram     │
└──────────────────────────────────────────────────────────────────────┘
```

- **Per-track toggles:**
  - **line** (processed, default on);
  - **raw** (raw points for short spans; debug);
  - **flags** (raw points coloured by flag; ≤ 3 days);
  - **stays** (stay circles).
- Right-click on the map gives: **Add place here**, **Add note here**, **What was here?** (finds days that passed within 100 m of the point using `/days?bbox`).

## Map layer registry

Every kind of thing on the map is a **layer descriptor**. New geo data types plug in by adding a descriptor kind and a renderer. Nothing else in the map code changes.

```ts
// apps/web/src/map/layers/types.ts
type MapLayerKind =
  | "track-lines"
  | "track-points"
  | "track-flags"
  | "stays"
  | "playback"
  | "places"
  | "notes"
  | "activities"
  | "heatmap"
  | "fog"
  | "geojson"
  | "raster";

interface MapLayerDescriptor {
  id: string;
  kind: MapLayerKind;
  label: string;
  visible: boolean;
  opacity: number;
  order: number; // z-order within the overlay stack
  params: Record<string, unknown>; // e.g. { trackId, colorBy: 'track'|'time'|'mode' }
}

interface LayerRenderer<K extends MapLayerKind> {
  kind: K;
  useData(desc: MapLayerDescriptor, view: { range; bbox; zoom }): QueryResult; // TanStack Query hook
  toMapLibre(desc, data, theme): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] };
}
```

- Renderers are registered in `src/map/layers/index.ts`.
- Paint styles come from `@outside/map-styles/overlays` so web and mobile match ([12](12-maps-and-themes.md#overlay-styles)).
- The layers panel state (visibility, order, opacity) is saved per user in `localStorage`.

## Heatmap

- **Long ranges or zoomed out:** `GET /cells?res=7` (or `9` above zoom 11), drawn as H3 hexagons (`cellToBoundary` → fill layer) and coloured by `log(hits)` on a sequential palette.
- **Zoomed in (≥ 13) and short ranges:** a MapLibre `heatmap` layer over the vertices of the `mid` or `hi` lines already loaded.

## Fog of war

1. `GET /cells?res=9&bbox=…` over the selected range (default: all time).
2. `cellsToMultiPolygon(cells)` (h3-js) merges the visited cells into polygons.
3. Build one polygon with an outer ring covering the viewport (padded) and the visited polygons as **holes**. Draw it as a semi-opaque fill (the "fog") with a soft outline.
4. Recompute when the viewport changes (debounced). Zoomed out (< 9), use res 7 cells so the hole count stays manageable.

If performance suffers on huge areas, a server-rendered fog mask raster is a fallback option ([15](15-build-order.md#ideas)).

## Places, notes, tags

- Places have a point plus radius or a drawn polygon (a simple polygon draw tool on the map), with name, notes and tags.
- Tag groups appear as collapsible filters in the layers panel. Toggling a group shows or hides its places.
- Notes show as pins with a popup (title, body, time, tags).
- All edits go through the same service as mobile sync, so `seq` and last-write-wins stay consistent ([06](06-api.md#sync)).

## Data fetching

- TanStack Query keys include the range, track IDs and **active version IDs**. A `version` SSE event invalidates the matching `/lines`, `/days`, `/segments` and `/cells` queries.
- `position` SSE events update the live markers directly without refetching.
- `import` SSE events drive the import progress UI.
