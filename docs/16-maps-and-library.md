# 16: Maps, library & import grouping

**Status:** built 2026-12-02 as build step 3b ([15](15-build-order.md)). Differences from this design are listed under [As built](#as-built). Decisions: [ADR 0014](adr/0014-maps-as-collections.md) (maps), [ADR 0015](adr/0015-import-source-grouping.md) (grouping sources on import).

> **Replaced by step 3f (2026-12-07).** Maps, map items, the personal map, the library and overlay layers are gone: there are tracks and collections on one main map ([ADR 0018](adr/0018-tracks-and-collections.md), [04](04-data-model.md#collections-lines-and-areas), [06](06-api.md#collections-places-notes-lines--areas-step-3f), [11](11-web-frontend.md#map-as-built-step-3f)). Import grouping (below) still stands; the rest of this page is history.

## Why

After step 3 almost nothing that was imported can be seen:

- **39 tracks** from one Google export, because Google gave each phone, reinstall or reset a new `deviceTag`. The map's track list is unusable, and one person's history is split into short pieces.
- **Overlay layers** (My Maps), **places** (2,928 visited, 31 saved) and **visits and trips** (32,631) are in the database, but no API or page shows them.
- There's nowhere to **organise** things: a trip's pins, a saved list, your own notes.

Two changes fix this:

1. **Import grouping:** an import puts sources that hand off to each other (the same person's successive phones) into one track. Sources that record at the same time stay separate.
2. **Maps and a library:** a _map_ is a named collection of things to show together. Everything you own is browsable in a _library_ and can be added to any map.

Long-range viewing (a year, all of it) stays in step 5 ([10](10-timeline-and-playback.md)).

## Import grouping

### What the data looks like

The reference Google export has 39 `deviceTag`s. Before 2019 Google recorded nothing else about the device: no model, no OS version, no phone or tablet flag. Only the 4 newest devices have `formFactor`, `platformType` and `osLevel`, and Settings.json names 3 of them. But the tags mostly **hand off**: one ends the day the next begins. A few run in parallel (a tablet, a second phone, or an old phone still reporting from a drawer).

### Suggested groups

During analysis each importer's sources record the set of days they have points on (the analysis builder does this for every importer). A generic step then suggests groups:

1. Sort sources by their first day.
2. For each source, find the groups it could continue: groups whose days overlap the source's on at most `max(2, 2% of the source's days)` days, and which don't extend past the source's start by more than that.
3. Join the candidate that ended most recently (the latest handoff). If there is none, start a new group.
4. Name a group after its newest named device (Settings.json), otherwise “Google phone <first year>–<last year>”.

On the reference export this turns **39 sources into 3 groups**:

| Points    | Sources | Span      |
| --------- | ------- | --------- |
| 1,746,538 | 20      | 2009–2023 |
| 566,045   | 13      | 2015–2022 |
| 178,255   | 6       | 2016–2023 |

The second and third are chains of devices that ran in parallel with the main one. The current phone (SM-S901E) lands in the third because it overlapped the previous phone for about three months. This is why the suggestion must be **visible and editable**, not silent.

### On the Imports page

- The sources table becomes a **source timeline**: one bar per source along a shared date axis, coloured by group, ordered by start date.
- Each group is one row of settings (target: new track with a name, existing track, or skip). Sources can be moved between groups, split out into their own group, or skipped.
- Moving a source into a group it overlaps shows a warning with the number of overlapping days: points from both devices will interleave (a zig-zag between a phone in your pocket and a tablet at home). The run's “only from / until” filters remain the way to trim an overlap.
- Groups apply across sections of the same import: Semantic History visits keyed by the same `deviceTag` follow their Records.json source into the merged track.

### Run and storage

- `SourceTarget` `kind: "new"` gains an optional `group` id. Sources with the same group share one new track.
- A track can now have **several origin keys**. `tracks.origin_key` moves to a new table:

  | Table           | Columns                                                    | Notes                                                                                                       |
  | --------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
  | `track_origins` | `owner_id`, `origin_key`, `track_id` FK → tracks (cascade) | PK `(owner_id, origin_key)`. Filled from `tracks.origin_key` by the migration, which then drops that column |

  A re-import resolves every source key through `track_origins`, so it finds the merged track again. Sending a source into an **existing** track also records its key there, so the next import of the same export needs no mapping.

- **Unattributed Semantic History** (visits Google didn't tag with a device): a new option, on by default, “Attach to the track that was recording at the time”. For each such segment the sink picks, among the tracks this import touched, the one with points within an hour of the segment; otherwise the segment is skipped and counted ([ADR 0016](adr/0016-tracks-hold-points.md); this used to fall back to a default track).
- Points from merged sources keep their source in `extra` (`googleDeviceTag`), so a later split or a per-device question stays answerable.

### What doesn't change

- **Existing tracks are never merged.** Grouping only decides where an import's own sources land. Undo still removes exactly what the import wrote.
- A device still owns exactly one track, and live phone data is unaffected.

## Maps

### Concept

A **map** is a named, ordered collection of **items**, each of which can be toggled. Items **reference** things in your library; nothing is copied. The same saved list can be on several maps, and deleting a map deletes nothing but the map.

- **Personal map:** every user has one, created automatically. It's the default when you open the map, and it starts with your devices' tracks and your own places and notes. New places and notes appear there because it contains “My places & notes”.
- **Imported maps:** importing a My Maps KMZ creates a map named after it, containing its layer. An option at import time combines several KMZs into one map.
- **Your own maps:** “Japan trip 2023” = the Japan Trip layer + the “Want to go: Tokyo” list + your history for those dates.
- **Everything:** a built-in view of everything you can see. It's what the map page shows today (all tracks for the chosen day), plus toggles for layers and place lists.
- **Sharing (later):** a `map_access` table like `track_access`. A shared map shows the viewer the items it can read; sharing a map grants read access to its layers and places, but tracks still need their own sharing.

### Item kinds

| `kind`        | `ref_id`  | Shows                                                                                    |
| ------------- | --------- | ---------------------------------------------------------------------------------------- |
| `track`       | track     | The track's points (and, with step 5, its lines). Optional `params: { from, to }`        |
| `layer`       | layer     | All the layer's features with their colours                                              |
| `tag`         | tag       | Places (and notes) with that tag, e.g. one saved list                                    |
| `tag_group`   | tag group | Places with any tag in the group, e.g. all “Google lists”                                |
| `place`       | place     | One place                                                                                |
| `own_content` | none      | Your places and notes with source `manual` (what you created in the app or on the web)   |
| `segments`    | track     | Visits and trips of a track for the viewed range (stays as dots, moves as lines by mode) |

### Data model

| Table       | Columns                                                                                                                                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maps`      | `id` uuid PK, `owner_id` FK, `name`, `description` NULL, `kind` (`personal` \| `standard`), `theme` NULL (user default), `view` jsonb NULL (`{ bbox }` to open at), `import_id` NULL FK (created by an import; undo deletes it), `created_at`, `updated_at`. One `personal` map per user (partial UNIQUE) |
| `map_items` | `id` uuid PK, `map_id` FK (cascade), `kind`, `ref_id` uuid NULL, `params` jsonb NULL, `visible` bool, `sort` int, `label` NULL (override), `style` jsonb NULL (colour or opacity override)                                                                                                                |

`ref_id` is polymorphic, so there's no foreign key. Deleting a track, layer, tag or place deletes the items that point at it (in the same service call). The API resolves items to names and counts, and silently drops any it can't find.

Maps are web-only at first. The phone keeps showing today's track and your places; syncing maps to the phone is an idea for later.

## Library

`/library` lists everything you own or that is shared with you, grouped:

- **Maps** (open, rename, delete).
- **Layers** (feature count, which import made it, which maps use it).
- **Places**: by tag group and tag (“Google lists ▸ Tall Towers”), and by source (“Google visited places (2,928)”, “My places”).
- **Tracks**, with their date ranges and point counts.

Every entry has **Add to map ▸** and **Open on its own** actions, and the list is searchable. The same picker opens from a map's “Add” button.

## Map page

- A **map switcher** at the top of the side panel: Personal (default), your other maps, and Everything.
- The panel lists the map's **items** with visibility toggles, drag to reorder, and remove; **Add** opens the library picker.
- **Data finding** (now, before step 5): each track item shows its date range and has “first day” and “last day” buttons, and the date picker marks days with data (from a small `/tracks/:id/days?month=` endpoint over raw points).
- The day picker stays: track items show one day of points until step 5 brings ranges.
- `/map` opens your personal map; `/maps/:id` opens a specific map, so a map has a URL (useful for sharing later).

### Revised 2026-12-03

- **Maps stack like layers:** the map page switches any number of maps on at once (the personal map by default), instead of picking one. An item on two maps is drawn once. The separate “Everything” view is gone; the library is where everything lives.
- **Three tiers** in the panel, bottom to top: **Base map** (theme), **Map data** (layers, place lists, places) and **Timelines** (tracks, visits & trips). The timeline bar only appears when a timeline is visible.
- **Styling per item or for a whole section** (“Style all”): colour, opacity, marker shape (dot, star, pin, heart, flag, square) and size for points, width for lines, stored in `map_items.style`. Starred places (a tag named “Saved places” or “Starred…”) show as stars unless the item picks another marker.

### Revised 2026-12-05 (step 3c)

Dozens of maps are normal (every My Maps file is one), and a checkbox per map doesn't scale: the reference export gives 30.

- **Map picker:** a dropdown button ("Personal + 2 more") opens a searchable list grouped into Personal, Your maps and Imported, with each map's item count. **Tick** a map to add it to what's shown (untick to remove it); **click its name** to switch to that map alone. Stacking stays as it is.
- **Timelines belong to the personal map** ([ADR 0017](adr/0017-timelines-on-the-personal-map.md)). With the personal map on, a Timelines section lists every track you can read: your own (on by default), then "Shared with you" (off by default). Each has a toggle, "show only this", and first/last day. With the personal map off there are no timelines and no timeline bar. Tracks are no longer added to maps; visits & trips items stay map items, under Map data.
- **Fewer maps by cleanup, not by design:** maps you don't want are deleted from the library. Deleting a map deletes its items, never the content they point at.
- **Visits & trips come with the timelines:** with the personal map on, each shown track's imported visits & trips (Google Timeline) are drawn for spans up to a month, in the track's colour: trips as a fine dotted line, stays as rings. A **Visits & trips** list under Timelines shows them in time order (place or travel mode, times, duration, distance); clicking one flies the map to it. A switch turns them off.
- **Hover and click tracks:** a wide invisible hit line lets the cursor snap a marker to the nearest point (a loaded point, or a day-line vertex on long ranges) with a hover card; clicking pins the full point popup. Places, visits, trips and map features get a pointer cursor and a short hover card too (areas only the cursor), with the full details on click; live dots show the track and how long ago. Tracks can be coloured by **speed**, **elevation** or **activity** (Track / Speed / Elevation / Activity under the base map, with a legend). Activity takes each stretch's travel mode from the visit or trip it falls in: Google Timeline's mode where the track has one, otherwise the mode processing found (speed, plus the point's recorded activity); Google's dotted trips take their mode's colour too. It needs a month or less (the visits & trips limit); gradients are drawn as one short line per pair of points so MapLibre can colour each by value.
- **Every track looks different:** the palette has 16 colours and a new track takes one its owner isn't using yet. The Tracks page offers "Give each track its own colour" when some of yours share one.
- **Stepping keeps the unit:** with a week, month or year selected, ‹ › step a week, a calendar month or a calendar year, and « » jump to the previous/next week, month or year with data.

### Revised 2026-12-07: docked panels

The map page's panels dock to the screen's edges instead of floating over the map, and each minimises to a slim strip (remembered per browser). **Left ("Map"):** collapsible sections (each folds to a one-line summary) for Maps, **Tracks** (was Timelines: colour by, the track rows, and the visits & trips switch, since they belong to tracks), Lists, and Map data (its "+ Add" in the header). **Right ("Details"):** tabs for **Places** (the places of the lists on the map) and **Visits & trips** (for the selected range). The map sits between them, so its zoom/compass controls are left of the right panel. The timeline bar is docked along the bottom of the page, full width (under the map and both panels), whenever tracks are shown. The content model is unchanged until [ADR 0018](adr/0018-tracks-and-collections.md) (step 3f).

## Places & lists (step 3d, built 2026-12-06)

**As built:** the **Places** page (`/places`) has the lists on the left (pick one to filter; "In no list"; ⋯ to edit name, group, colour and marker, merge into another list, or delete; new lists and groups) and the places on the right (search names and notes, filter by source, a paged table with list chips, select rows to add to or remove from a list or delete; per row: edit, show on map, delete). The map's place popup shows the place's lists with ✕, "Add to list ▾", edit and delete; right-clicking the map offers "Add place here" (a manual place, with lists). A list's marker and colour are used for its places on maps (an item's own style still wins); without one, "Saved places"/"Starred…" lists keep their star. A phone that doesn't know about icons leaves a list's icon alone when it syncs the list. **Lists on the map** (revised 2026-12-06): the lists on the map are the **personal map's list items**, so they stay on in every browser (and are ready for the phone). The map page's **Lists** picker (under Maps; tick to add, click a name for only that list) adds a list to the personal map or shows/hides it, and turns the personal map on. Everything on the personal map that holds places (lists, whole list groups, _My places & notes_) is listed under **Lists** (tick to show/hide, ⋯ to style or remove), not under Map data, and all their places fill the sidebar. Imports put lists called _Saved places_, _Starred_ or _Favourites_ on the personal map when they create them. The shown lists' places are listed in a sidebar on the right (search; click one to fly to it and open its popup; it collapses to a button). On the Places page, a picked list or group has a **Show on map** button in its header, and every list and place row has a map button; they open `/map?lists=<id,…>` (or `?place=<id>`), which puts them on the personal map and fits to them. Each place shows when its source says it was saved or reviewed, and where it came from, with **Details** for the source's whole record (`GET /places/:id`); the Places table shows the date, not the source. Not built yet: the phone's list picker, and a separate favourite toggle (a favourites list does the job).

Design:

Lists are tags and groups of lists are tag groups, as imports already create them ("Google lists ▸ Tall Towers", "Google Maps ▸ Saved places"); a place's lists are its `tag_ids`. No new tables.

- **Lists:** create, rename, colour and icon, move into a group, merge (every place in A gains B, then A is deleted), delete (places keep their other lists). Deleting a tag soft-deletes it (`deleted_at`) so the phone hears about it through `/sync`.
- **Places page** (`/places`): search by name or address; filter by list, group and source (manual, saved, visited, reviews…); a table with the place's lists as chips. Select places to add to or remove from a list in bulk. Edit name and notes, delete, show on the map. Imported visited places (2,928) are hidden unless the "Visited" source is picked, so the page stays about places you chose.
- **Map:** the place popup shows its lists with "Add to list ▸" and "Remove", and a favourite star (the "Saved places" list, or a list you mark as favourites). A click on an empty spot with "Add place" offers a new place there.
- **API:** `GET/POST/PATCH/DELETE /tags` and `/tag-groups`; `GET /places?q&tag&source&limit&cursor` (list view, not GeoJSON), `POST/PATCH/DELETE /places/:id`; `POST /places/tags { placeIds, add?: tagIds, remove?: tagIds }`; `POST /tags/:id/merge { into }`. Every write bumps the row's `seq` and `updated_at`, so `/sync` sends it to the phone, and the phone's own edits still win by last write.
- **Phone (later):** a list picker on the place form; the favourite star.

## API

| Method & path                                            | Purpose                                                                                |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /maps` / `POST /maps`                               | List your maps (the personal one first) / create one                                   |
| `GET /maps/:id`                                          | The map with its items resolved (`{ item, name, count, color, range }`)                |
| `PATCH /maps/:id` / `DELETE /maps/:id`                   | Rename, theme, description / delete (not the personal map)                             |
| `POST /maps/:id/items`, `PATCH`/`DELETE …/items/:itemId` | Add, toggle, reorder, restyle, remove items                                            |
| `GET /library`                                           | Summary of maps, layers, tag groups and tags with counts, place sources, tracks        |
| `GET /layers/:id/features?bbox=`                         | GeoJSON FeatureCollection                                                              |
| `GET /places?tag=&tagGroup=&source=&bbox=`               | GeoJSON of places (and notes for `own_content`)                                        |
| `GET /segments?track=&from=&to=`                         | A track's stays and moves for a range (step 5's endpoint, brought forward for one day) |
| `GET /tracks/:id/days?from=&to=`                         | Days that have points, with counts, for the date picker                                |

## Build plan

1. **Import grouping:** `track_origins` migration; analysis day-sets and the group suggestion; the source timeline on the Imports page; grouped run targets; attach-by-time for unattributed segments. Check by re-importing the reference export: 3 tracks instead of 39, the semantic segments on them.
2. **Maps and items:** migration (`maps`, `map_items`, personal map backfill), the API, item resolution; My Maps import creates maps; undo deletes them.
3. **Library and map page:** `/library`, the map switcher and items panel, layer, place and segment rendering, days-with-data in the date picker.
4. Docs: 04, 06, 08 and 11 updated to match, and 15 marked done.

## Open questions

1. Should the personal map also include your shared-with-me tracks by default, or only your own devices? (Default: only your own.)
2. Visited places (2,928): keep them out of every map by default (library only), or add a “Visited places” item to the personal map? (Default: library only; it's a lot of dots.)
3. When a source in a merged group overlaps, should the run offer to keep only the newer device's points during the overlap? (Default: no; use the date filter.)

## As built

Checked end to end with the reference Google export (Records.json, Semantic History, saved lists and three My Maps files):

- **Grouping:** 39 devices → **4 suggested tracks** (the main phone chain 2009–2023 with 20 devices, a parallel chain 2015–2022 with 13, SM-S901E with 5, and one 85-point device from 2016 that overlaps everything). Of 15,167 visits and trips Google didn't attribute, all but 25 attached to the track recording at the time.
- **Group names** use a device Settings.json named only if it recorded at least a quarter of the group's points; otherwise “Google phone <years>”.
- **`tracks.origin_key` is kept** as an informational “created from” field (the track API shows it); its unique index was dropped and lookups use `track_origins` (migration `0004_maps_and_grouping` copies existing keys).
- Points that share a track with other sources carry `extra.source` (their origin key), unless the point already names one (an Outside track export of a track that held several sources).
- **Places by source** (e.g. every Google visited place) go on a map as an `own_content` item with `params.source`, rather than a separate item kind.
- The **personal map** is created on first use (`GET /maps`, or when a device is created) rather than by a backfill.
- **`/days`** with `limit=1` answers “previous/next day with data” from one index probe per track instead of grouping every point.
- The import source timeline offers per-source group, “own track” or “skip”, and warns about overlap; “own track” sources get a new track named after the source (no separate picker).
- KML imports have a **Maps** option: one map per file (default), one combined map, or none.
