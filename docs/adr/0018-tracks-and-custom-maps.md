# ADR 0018: Two kinds of content, tracks and custom maps, on one main map

- **Status:** proposed (supersedes [ADR 0014](0014-maps-as-collections.md) and [ADR 0017](0017-timelines-on-the-personal-map.md) once accepted)
- **Date:** 2026-12-07

## Context

Steps 3b–3d grew the map page one piece at a time: maps (collections), a personal map, timelines, visits & trips items, layers, lists, list groups, "Map data", "Add to a map", and a Lists picker. On 2026-12-06 the user found it disjointed: the same thing appeared in two sections, the panel was too heavy, and there was no clear answer to "what is this object?". We agreed the content model first, then the screens.

## Decision

There are **two kinds of content**, shown on **one main map**.

### Tracks: what was recorded over time

- A track is anything recorded over time: a phone (a device _is_ its track, [ADR 0007](0007-separate-tracks-no-merging.md)), a location-history import, or a timed recording (Strava activity, timed GPX/FIT/TCX, KML `gx:Track`).
- A track holds **points** (with speed, elevation, accuracy, battery…), **visits & trips** (Google's, or found by processing), **activities** (workouts), and the **visited places** its visits point at. All of this belongs to the track; none of it is a separate thing to add.
- On the map: a line and points in the track's colour, coloured by track, speed, elevation or activity. Visits & trips have an on/off switch inside the Tracks section.

### Custom maps: what you keep, with no time

- A custom map holds **points** (places), **lines** and **areas**, each with all of its source data (nothing dropped, CLAUDE.md rule 12). It has a name, colour, marker, description, and optionally a **folder** (one level).
- **Points are shared**: one place can be in several custom maps, like a café that's both in "Eating places" and reviewed. Edit it once and it changes everywhere; the phone syncs it once. **Lines and areas belong to one custom map.**
- Sources: Google saved lists, saved places, reviews and labelled places (folder "Google"), each My Maps file (pins, lines and areas in one custom map, folder "My Maps"), untimed GeoJSON/KML/GPX routes, OwnTracks regions, and your own places ("My places", created for everyone; new places from the map go there unless you pick another).
- Storage keeps today's structure, extended: a custom map is a `tags` row (`color`, `icon`, `group_id` → folder, plus `description`), points are `places` with `tag_ids` membership, and lines/areas are `layer_features` that belong to a custom map. Folders are `tag_groups`. Table names stay (they're the sync contract with the phone); the UI and docs say **custom map** and **folder**.

### The main map

- One map. **What's on it is chosen in the browser** (local storage), as timelines already were: your own tracks on and shared tracks off by default, plus the custom maps and folders you tick. Named "views" can come later as a client-side preset of the same choices.
- `maps` / `map_items` (server-side collections, the personal map, "Add to a map", the Library page) are retired. Their only real use, an imported My Maps file kept together, is covered by that file becoming one custom map.

### Layout

- **Left panel**, docked to the screen's left edge and minimisable: collapsible sections **Tracks** (rows, colour by, visits & trips switch) and **Custom maps** (rows by folder, a picker to add more).
- **Right panel**, docked to the right edge and minimisable: what's in what's shown: **Places** (the points of the shown custom maps; search, click to fly to and open) and **Visits & trips** (for the selected range).
- The map sits between them; its zoom/compass controls are at the map's own right edge (so left of the right panel), and the timeline bar along its bottom.

## Alternatives considered

- **Keep maps as server-side collections** ([ADR 0014](0014-maps-as-collections.md)): a third container next to lists and layers; it's what made the panel disjointed.
- **Each custom map owns its points** (copies): simpler, but the same place saved in two lists, or reviewed and saved, would become copies that drift apart.
- **A visits & trips item per track**: visits are part of the track, so they get a switch under Tracks instead.

## Consequences

- Migration: each layer's features move into a custom map (a new tag with the layer's name, reusing the import's pin list when a My Maps file brought both); `maps`/`map_items` are dropped; the personal map's "what's on" is not carried over (it was browser state for tracks already).
- The Places page becomes the **custom maps** page (folders, custom maps, their points/lines/areas; edit, merge, move, show on map).
- Visited places (`google-visit`) move out of the places views into tracks' visits, which is where they mean something.
- The phone keeps syncing places and custom maps (tags); lines and areas are web-only for now.
