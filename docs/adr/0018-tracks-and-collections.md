# ADR 0018: Two kinds of content, tracks and collections, on one main map

- **Status:** accepted and built 2026-12-07 as step 3f (supersedes [ADR 0014](0014-maps-as-collections.md) and [ADR 0017](0017-timelines-on-the-personal-map.md)); see the amendment below
- **Date:** 2026-12-07

## Context

Steps 3b–3d grew the map page one piece at a time: maps (collections), a personal map, timelines, visits & trips items, layers, lists, list groups, "Map data", "Add to a map", and a Lists picker. On 2026-12-06 the user found it disjointed: the same thing appeared in two sections, the panel was too heavy, and there was no clear answer to "what is this object?". We agreed the content model first, then the screens.

## Decision

There are **two kinds of content**, shown on **one main map**.

### Tracks: what was recorded over time

- A track is anything recorded over time: a phone (a device _is_ its track, [ADR 0007](0007-separate-tracks-no-merging.md)), a location-history import, or a timed recording (Strava activity, timed GPX/FIT/TCX, KML `gx:Track`).
- A track holds **points** (with speed, elevation, accuracy, battery…), **visits & trips** (Google's, or found by processing), **activities** (workouts), and the **visited places** its visits point at. All of this belongs to the track; none of it is a separate thing to add.
- On the map: a line and points in the track's colour, coloured by track, speed, elevation or activity. Visits & trips have an on/off switch inside the Tracks section.

### Collections: what you keep, with no time

- A collection holds **points** (places), **lines** and **areas**, each with all of its source data (nothing dropped, CLAUDE.md rule 12). It has a name, colour, marker, description, and optionally a **folder** (one level).
- **Points are shared**: one place can be in several collections, like a café that's both in "Eating places" and reviewed. Edit it once and it changes everywhere; the phone syncs it once. **Lines and areas belong to one collection.**
- Sources: Google saved lists, saved places, reviews and labelled places (folder "Google"), each My Maps file (pins, lines and areas in one collection, folder "My Maps"), untimed GeoJSON/KML/GPX routes, OwnTracks regions, and your own places ("My places", created for everyone; new places from the map go there unless you pick another).
- Storage keeps today's structure, extended: a collection is a `tags` row (`color`, `icon`, `group_id` → folder, plus `description`), points are `places` with `tag_ids` membership, and lines/areas are `layer_features` that belong to a collection. Folders are `tag_groups`. Table names stay (they're the sync contract with the phone); the UI and docs say **collection** and **folder**.

### The main map

- One map. **What's on it is chosen in the browser** (local storage), as timelines already were: your own tracks on and shared tracks off by default, plus the collections and folders you tick. Named "views" can come later as a client-side preset of the same choices.
- `maps` / `map_items` (server-side collections, the personal map, "Add to a map", the Library page) are retired. Their only real use, an imported My Maps file kept together, is covered by that file becoming one collection.

### Layout

- **Left panel**, docked to the screen's left edge and minimisable: collapsible sections **Tracks** (rows, colour by, visits & trips switch) and **Collections** (rows by folder, a picker to add more).
- **Right panel**, docked to the right edge and minimisable: what's in what's shown: **Places** (the points of the shown collections; search, click to fly to and open) and **Visits & trips** (for the selected range).
- The map sits between them; its zoom/compass controls are at the map's own right edge (so left of the right panel), and the timeline bar along its bottom.

## Alternatives considered

- **Keep maps as server-side collections** ([ADR 0014](0014-maps-as-collections.md)): a third container next to lists and layers; it's what made the panel disjointed.
- **Each collection owns its points** (copies): simpler, but the same place saved in two lists, or reviewed and saved, would become copies that drift apart.
- **A visits & trips item per track**: visits are part of the track, so they get a switch under Tracks instead.

## Consequences

- Migration: each layer's features move into a collection (a new tag with the layer's name, reusing the import's pin list when a My Maps file brought both); `maps`/`map_items` are dropped; the personal map's "what's on" is not carried over (it was browser state for tracks already).
- The Places page becomes the **collections** page (folders, collections, their points/lines/areas; edit, merge, move, show on map).
- Visited places (`google-visit`) move out of the places views into tracks' visits, which is where they mean something.
- The phone keeps syncing places and collections (tags); lines and areas are web-only for now.

## Amendment (2026-12-07, as built)

Decided with the user while building step 3f:

- **They're called collections**, not "custom maps" (renamed the same day: "custom maps" read badly). The UI, the `/collections` page, the API types (`Collection`, `CollectionsResponse`) and these docs say collection; the tables are still `tags` and `tag_groups`, and a collection's group is a **folder**. Timed imports (Strava, FIT, TCX, timed GPX, KML `gx:Track`) stay tracks.

- **Notes are in collections like places.** They already had `tag_ids`; a collection's points are its places and its notes. Notes show with their time, can be added to and removed from collections, styled, edited and deleted on the web (`/notes`), and the web can write one (right-click the map).
- **Every marker can be styled on its own, or follow its collection.** A collection's default style is its colour and marker (`tags.color`, `tags.icon`, which phones sync) plus size, opacity and line width (`tags.style`). A place, note, line or area can set any of these in its own `style`; unset fields follow the collection. `POST /styles` sets or clears many at once. Imported colours (My Maps) become the item's own style, so "reset" gives the collection's.
- **Places and notes say when they're from** (the source's own time, or when they were added or written) and show all their metadata in lists and popups.
- **"My places" is a system collection** (`tags.system = 'my-places'`, one per owner): made with the account (and by the migration for existing users), it can be renamed but not deleted or merged away. A new place or note that names no collection goes there, from the web or from a phone (only when the phone creates it).
- **Lines and areas are `layer_features` rows** with `owner_id`, `tag_id`, `import_id` and `style`; `layers` went with `maps` and `map_items`. Raster overlays (never built) would come back as their own thing if wanted.
- **The migration** (`0008`–`0010`) made one collection per layer in a folder per importer ("My Maps", "GeoJSON", "GPX"), reusing the pin list a My Maps import had already made, turned the layers' pins into places (one place for a pin in several files: points are shared), put OwnTracks regions and the phone Timeline's labelled places into collections, moved map item styles onto what they styled, and gave starred lists a star. The folder names Google imports use ("Google lists", "Google Maps") are unchanged, so re-imports still find their lists.
- **Markers look like My Maps'** (a coloured disc with a white Material Icons symbol, a pin, or a dot); My Maps icon codes map onto them on import, so a file's pins keep their icons.
- **Browser state** is `outside.map.collections` (which collections are added, and which of them are shown) next to `outside.map.timelines`. With nothing chosen, My places and starred lists are on.

## Amendment (2026-12-08, 0.4)

The names above are from 0.3. Since [ADR 0021](0021-fresh-start.md) the tables are `collections`, `folders` and `collection_features` (`collection_ids`, `folder_id`, `collection_id`), the API is `/collections` and `/folders`, and phones sync `collection` and `folder`. The 0008–0010 migration is gone with the rest of the old migrations: 0.4 starts from a fresh database.
