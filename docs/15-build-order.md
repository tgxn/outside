# 15: Build order, ideas & open questions

This is the order things get built in. Each step leaves something usable from end to end. OwnTracks data came in through a one-time import (step 3).

## Where things stand (2026-12-26)

Steps 1–4 and the work that grew out of step 3 (3b–3d, 3f) are built; 3e was dropped. Outside is now the primary tracker: OwnTracks is retired, and the OwnTracks and Google Timeline histories are imported. The phone's map has caught up with much of the web's ([so far](#phone-catch-up-so-far)).

**Next, in order** (re-prioritised 2026-12-26; one PR per item):

1. **Phone catch-up:**
   1. Collections' lines and areas on the map, so imported My Maps show in full, styled like the web.
   2. Show/hide per track in the Map layers panel (your own on, shared off).
   3. Google's visited places hidden from the Notes & Places list, as on the web.
   4. A collection picker and favourite in the place and note editors.
2. **Clean-up:**
   1. ~~Remove what isn't used~~ (done 2026-12-29 in `true_up`, [below](#cleanup-2026-12-08)).
   2. One set of names: "visits" and "trips" in the app and docs, for what the code calls stays, moves and segments.
   3. `server_modules`: server modules by domain (collections, tracks).
   4. `web_split_pages`: the big pages and the map view in pieces, one confirm dialog, loading and error states.
3. **New features:**
   1. Drawing on the web: lines, areas and circles (moved from step 7), and renaming them.
   2. Place detection (user's idea, 2026-12-26): circles for places you know ("Sam's house", "The pub"), kept in **one built-in collection per user** called Place detection (`collections.system = 'place-detection'`, like My places). A circle is a **place with a centre and `radius_m`** (decided 2026-12-29): visits already link to places, places already sync to the phone and have names, and matching already uses the radius. It's kept only in that collection, separate from ordinary places: the pub's marker in a collection is one place, its detection circle another. Time spent inside a circle shows as a visit ("At the pub, 19:10–22:40"). To build:
      - drawing, moving and resizing circles on the web, drawn as circles from their centre and radius rather than as markers;
      - matching stays only against these circles (processing now matches any place within its `radius_m`), and again over past days when a circle is added or changed;
      - a visits list from our own stays;
      - the radius gone from ordinary places, which no longer need one;
      - circle names hidden on shared tracks (`visibleSegment` passes place names through today).

      Future: circles from Home Assistant zones, Google's visited places or OwnTracks regions; our own activity detection.

   3. Pictures and voice notes: a long-press note on the phone can take pictures and record audio, offline too, and both show on the web. Files go under `DATA_DIR/media`. Needs a design first: upload and offline queue, size limits, and who can read a file.

**Later:** copying some data to Home Assistant over MQTT ([step 6](#6-home-assistant)), once points and metrics have settled; steps 5 and 7.

**Not planned unless asked for again** (2026-12-26): deleting a time range of raw points, custom processing presets, speed, elevation and activity colouring on the phone (the phone stays simpler than the web), and activities cut from a track.

### Phone catch-up so far

All checked on the phone (2026-12-25).

- **2026-12-22:** the collections that are on show their places and notes on the phone's map with the web's markers, styles and labels (My places and lists of favourites until you pick others). The location dot has an arrow for the direction of travel, and a row shows the live speed, heading and altitude.
- **2026-12-23:** the map is the home screen, with Settings (Tracking merged in, its health checklist rolled up to "OK") sliding in from the left and Notes & Places from the right instead of tabs; the compass and credits are the map's own buttons, and two fingers no longer tilt it. The location dot, the live row and the locate button come from the tracker's fixes instead of a second GPS request of MapLibre's, so the dot no longer stays at an old position after the app was in the background, and the map stops following the tracker while the app is in the background. The map shows several days at once (a week, month, year or any range, from presets in the day sheet or a long-press in its calendar), drawn from day lines beyond three days like the web, with the web's range helpers moved to `@outside/shared`.
- **2026-12-24:** a Map layers panel, sliding in from the right like Notes & Places, picks the collections the map shows.

**Smaller leftovers:** notes from imports (no format produces them yet).

**Not yet run on the phone:** the phone sensors and the pairing prompt (both 2026-12-26). They go on with the next full server and app upgrade.

## Build order

### 1. Foundation + web map ✅ (built 2026-12-01)

Status: done. Server integration tests cover the done-when criteria (idempotent ingest, duplicates on re-send), and an end-to-end run through the web map was checked in a browser. Differences from the plan:

- Device-token lookups go straight to Postgres (one indexed join); the `devtok:` Redis cache wasn't needed.
- **A device owns exactly one track** ([ADR 0007](adr/0007-separate-tracks-no-merging.md)). Add device creates both, and ingest batches no longer name a track. There's no separate token "rotate": re-pairing a device issues a new token and keeps its track.
- Map themes are one OpenMapTiles layer builder plus a palette per theme ([12](12-maps-and-themes.md#outsidemap-styles-package)), not separate JSON files.
- Track sharing has a UI (**Tracks → Edit & share**), backed by `GET /users/directory`.

Planned scope:

- Monorepo scaffold (Yarn 4 workspaces, tsconfig, ESLint/Prettier, Vitest), `docker/compose.dev.yml`.
- Server: config, Drizzle schema and initial migrations (all tables in [04](04-data-model.md)), Redis, error and logging middleware, `/health`.
- Auth: setup, login and sessions; users (admin); devices with pairing codes and device tokens.
- Tracks CRUD. `POST /ingest/points` with idempotent insert. Simple live position + SSE.
- `@outside/map-styles` with the four themes. Web: login/setup, `/map` with the theme switcher, a track list, and raw points for a day as a line (no processing yet). Devices page with the QR pairing code.
- **Done when:** a `curl` ingest shows up on the web map, and re-sending the same batch reports duplicates.

### 2. Mobile tracker + map ✅ (built 2026-12-02)

Status: done. Checked end to end on an Android 17 emulator, then in daily use on the phone, where it has replaced OwnTracks.

- **First phone build crashed on launch** (EAS build 3). Release builds are minified by R8, which removed a constructor WorkManager creates by reflection. Fixed with a keep rule in `modules/outside-tracker/android/proguard-rules.pro`.
- **Checked on the emulator** with a minified release build: launch, pairing by deep link, recording in a foreground service, WorkManager upload (all fixes reached the server), restart after an app update, the map, sync, export queue and the debug log. Local builds have since been dropped: all builds go through EAS, and native changes are checked on a preview build ([apps/mobile/README.md](../apps/mobile/README.md#6-checking-a-native-change)).
- Typecheck and lint are clean; the server parts are covered by tests (`/sync`, `PATCH /device/config`).

Differences from the plan ([07](07-mobile-app.md#outside-tracker-native-module)):

- `SQLiteOpenHelper` instead of Room, and `HttpURLConnection` instead of OkHttp.
- Keystore AES-GCM instead of the deprecated EncryptedSharedPreferences.
- TOFU certificate pinning is deferred. Install the CA instead; cleartext HTTP is allowed for LAN testing.
- Collections had no UI on the phone at first: they were synced and stored. The phone catch-up adds them, starting with their markers on the map (2026-12-22), picked in a Map layers panel that slides in from the right like Notes & Places (2026-12-24).

Planned scope:

- Expo app shell (tabs) and EAS profiles (`development`, `preview`).
- `outside-tracker`: foreground service, modes, FixStore, WorkManager uploader, boot receiver, encrypted credentials, JS API and events (certificate pinning deferred).
- Pairing (QR + in-app login), the Tracking tab with the health checklist, the Settings tab, export queue, debug log.
- Map tab showing today's local fixes plus server data. Notes and places with offline outbox and `/sync`.
- **Done when:** the app can replace OwnTracks as the phone's tracker.

### 3. Imports ✅ (built 2026-12-02)

Status: done; the OwnTracks and Google histories are both imported. Checked against a real Google Takeout ([08](08-importers.md#importer-catalogue)):

- **Records.json** (1.35 GB): 2,490,835 points into 39 device tracks in about 2.5 minutes; a second import reported every point as a duplicate and created no tracks; undo removed everything in 3 seconds. Memory stays bounded (the import also ran with the heap capped at 160 MB).
- **Semantic History:** all 32,631 visits and trips, on the right device tracks (or the track you pick for unattributed ones), plus 2,928 places.
- **Saved lists** (31 places; the 4 rows Google gives no coordinates for are listed) and **My Maps** KMZs (3 layers, 119 features).
- Everything else is covered by tests with synthetic fixtures: 22 importer tests and 10 server import tests (upload, analyse, run, re-run, filter, cancel, inbox, undo with soft-deleted places).

Differences from the plan:

- Zips are **extracted once** during analysis; importers only see plain files (no streaming zip dispatch).
- Points are written with the same `unnest … ON CONFLICT DO NOTHING` statement as live ingest, not `COPY` into a temp table.
- Importer options are a small field list (`string`, `number`, `boolean`, `enum`) rather than JSON Schema, and every importer declares a `howTo` (where to get the files), shown on the Imports page.
- Not built: the OwnTracks recorder-HTTP-API importer (dropped: the migration is done), notes from imports (no format produces them yet), and the Home Assistant backfill (step 6, same sink).
- Imports and undo queue a full processing re-run of every track they touch (since step 4).
- Since (2026-12-08): imports can be cancelled (what a run wrote is removed), retried with other choices, and resume after a worker restart; deleting an import record (`DELETE /imports/:id`); and moving a track between servers as one file (**Tracks → Export**, read back by the `outside-track` importer, [ADR 0020](adr/0020-track-export-format.md)).

Planned scope:

- `@outside/importers` framework, the `import` queue, upload/analyse/run/undo endpoints, the `/imports` UI.
- Importers: OwnTracks `.rec`; Google `Records.json`, Semantic History, on-device `Timeline.json`, Maps places and saved lists; GPX, KML, GeoJSON, CSV; FIT, TCX, Strava.
- **Done when:** the full OwnTracks history and the raw Google export (with visits and activities) are imported into separate tracks, and undo works.

### 3b. Maps, library & import grouping ✅ (built 2026-12-02; maps and the library replaced by collections in 3f)

Design: [ADR 0014](adr/0014-maps-as-collections.md) (superseded), [ADR 0015](adr/0015-import-source-grouping.md), and import grouping in [08](08-importers.md#sources-that-hand-off). Added after step 3 showed that imported data was split into too many tracks and couldn't be seen. Done: the reference export imports as 4 tracks (from 39) with their visits attached, and the My Maps trips, saved lists and personal places each show on a map. The grouping stays; maps, map items and the library went in 3f.

- **Import grouping:** suggest groups of sources that hand off (39 Google devices → 3 tracks on the reference export), shown as a source timeline on the Imports page and editable; `track_origins`; attach unattributed visits to the track recording at the time.
- **Maps:** `maps` + `map_items`, a personal map per user, My Maps imports create maps.
- **Library and map page:** `/library`, map switcher and items panel, layers, places, visits and trips for the viewed day, days-with-data in the date picker.
- **Done when:** re-importing the reference export gives 3 tracks with their visits attached, and the My Maps trips, saved lists and your own places can each be viewed on a map and pulled into the personal map.

### 3c. Track cleanup & map UX ✅ (built 2026-12-05)

Real use of the web and the phone showed that the phone saw less than the web, that a track can look empty without saying why, and that the map switcher doesn't scale.

Status: done. Server tests cover `GET /tracks/:id/contents`, the track list's processing preset, and refusing a new track for records without a device.

- **Phone map shows every track** (done 2026-12-05, checked on the phone 2026-12-25). The Map tab used to load only the phone's own track, so days before pairing were empty. It now loads every track you can read for the day (your devices, imports and tracks shared with you), each in its own colour, with unsent fixes continuing the phone's own line, faded (originally a dashed magenta line), a server/unsent legend, and buttons that jump to the previous/next day with data.
- **Devices stay separate tracks** (decided 2026-12-05, [ADR 0007](adr/0007-separate-tracks-no-merging.md)). The five OwnTracks phones keep their own tracks; nothing to build.
- **No tracks without points** ([ADR 0016](adr/0016-tracks-hold-points.md), built). "Google Timeline" (0 points) holds only the 25 trips from 2014–2015 that Google didn't tag with a device and that no track was recording: the leftovers of 15,167 such visits and trips, all others of which sit on the Google tracks. Delete it. The Imports page now skips such leftovers by default (counted as unresolved) and only offers an existing track or Skip for them; the server refuses a new track.
- **See what's in a track** (built). Click a track's name on the Tracks page: points (raw and after cleaning), visits and trips (imported and found), places visited, workouts, days per year, the imports that wrote to it, live-uploaded points, and buttons for the first and last day on the map. The table shows a one-line date range, the processing preset (and "custom" when changed), and badges that don't truncate.
- **Map picker** (built, then replaced in 3f by the collection picker): searchable dropdown; tick to add a map, click a name to switch to it.
- **Timelines on the personal map** (built, [ADR 0017](adr/0017-timelines-on-the-personal-map.md); since 3f the map's Tracks section, [ADR 0018](adr/0018-tracks-and-collections.md)): every track you can read, your own on by default, shared ones off.
- **Visits & trips with the timelines** (built): the shown tracks' Google Timeline visits & trips are drawn (dotted trips, ringed stays) and listed in time order under Timelines; click one to fly to it.
- **A colour per track** (built): 16-colour palette, new tracks take an unused one, and the Tracks page can recolour tracks that share a colour.
- **Track styling and inspection** (built 2026-12-05): tracks are a thin long-dash line (collection lines stay solid, trips dotted). Hovering a track snaps a marker to the nearest point with a quick card (time, speed, altitude, accuracy, battery); clicking pins a full popup from `GET /points/detail`. Tracks can be coloured by **speed** (10 km/h bands, a hard switch to magenta over 120, 200+ capped), **elevation** (any range: day lines bring altitudes with `alt=1`) or **activity** (walking, cycling, driving, bus, train, boat, flying, at a place; Google Timeline's mode, else processing's), with legends; stretches with no value are grey. In those modes the hover card leads with the value. Visit, trip and collection popups list every property.
- **Better modes from speed** (built 2026-12-06, pipeline 2): reported speed when present, 15 s windows otherwise, median-based walk/run/cycle, and no "flight" from the jump into a move ([09](09-processing.md)). Runs 120 → 24 on samsung24, flights 56 → 4 on the main Google track. Bumping `PIPELINE_VERSION` re-processes every track when the worker starts (it did in your dev environment).
- **No filtering preset** (built 2026-12-06): pick "No filtering" under Processing to show a track exactly as recorded ([09](09-processing.md)).
- **Flights and standing still** (built 2026-12-22, pipeline 3, needs a check on your flight and a stationary day): the speed filter keeps steady fast travel (a tracked flight was dropped fix by fix unless the max speed was raised) while still dropping GPS jumps, and the live position follows a flight too. Lines on the web and the phone break only at gaps over 15 min that also cover 500 m, so standing still no longer leaves a hole. The worker re-processes every track on start; a speed override you set for the flight can go.
- **Left over (decided 2026-12-08):** the elevation/speed profile panel was dropped (colouring a track by speed, elevation or activity covers it; see Ideas); the phone's map catching up with the web is the [phone catch-up](#where-things-stand-2026-12-26); on-device activity recognition is in Ideas.
- **Stepping keeps the unit** (built): week/month/year selections step and jump by week, calendar month or year on the map; the processing page gets « » (previous/next day with data), ‹ › step by its 1–3 day span, and the span is remembered.
- **Done when:** the phone shows every track you can read on any day, the map picker stays one line however many maps there are, and every track's contents can be seen before you decide to keep or delete it.

### 3d. Places & lists ✅ (built 2026-12-06; lists became collections in 3f)

Status: done. Server tests cover places and lists (`apps/server/test/places.test.ts`), alongside the sync tests. The phone's list picker is part of the phone catch-up (it already receives web edits through `/sync`). Names below are 0.3's: since 0.4 lists are collections and tag groups folders ([ADR 0021](adr/0021-fresh-start.md)).

Imported lists (9 Google lists, Reviews, Saved places: 164 saved places, 192 reviews, 2,928 visited places) can be viewed on maps but not managed: there's no API to change a list or a place, no place editing on the web, and no list picker on the phone.

- **Lists:** create, rename, recolour/icon, merge one list into another, delete a list (its places stay). A list is a tag; a group of lists is a tag group (no new tables).
- **Places page:** search and filter (by list, by source), a table of places with their lists; add to / remove from lists in bulk, edit name and notes, delete, "show on map".
- **On the map:** the place popup gets "Add to list ▸", "Remove from list" and a favourite star; clicking the map can create a place (as the phone's long-press does).
- **API:** `POST/PATCH/DELETE /tags`, `/tag-groups`, `/places`, plus `POST /places/tags` (bulk add/remove). Web edits bump `seq`/`updated_at` like `/sync`, so the phone pulls them; last write wins ([ADR 0012](adr/0012-offline-sync-lww.md)).
- **Phone (after):** choose lists when creating or editing a place; favourite toggle.
- **Done when:** the Google lists can be tidied (merge "Default list(1)" into "Want to go", rename, delete), a place can be moved between lists on the web and the change reaches the phone.

### 3f. Tracks and collections ✅ (built 2026-12-07)

Agreed with you on 2026-12-07 after the map panel had grown disjointed: two kinds of content (**tracks**, recorded over time; **collections**, points/lines/areas you keep, in one level of folders, points shared between them) on **one main map** whose contents are picked in the browser. Decisions while building it are in [ADR 0018's amendment](adr/0018-tracks-and-collections.md#amendment-2026-12-07-as-built): notes are in collections like places, every marker can have its own style or follow its collection's, and places and notes show when they're from and all their metadata.

Status: done. `apps/server/test/collections.test.ts` covers My places, notes, KMZ → one collection with re-import and undo, lines and areas, merge and styles, alongside the places and sync tests. Migrations `0008`–`0010` converted existing data at the time (29 layers became 29 collections, 1,124 features became 880 places and 72 lines and areas); 0.4 started afresh without them ([ADR 0021](adr/0021-fresh-start.md)), and its names (tables, API) are collections and folders rather than the tags and tag groups below.

- **Data:** collections (tags) get `description`, a default `style` and `system` (My places); places and notes get their own `style`; `layer_features` belong to a collection (`tag_id`, `owner_id`, `import_id`, `style`); `layers`, `maps` and `map_items` are gone.
- **Imports:** My Maps, untimed GeoJSON and GPX each become one collection (folders "My Maps", "GeoJSON", "GPX"; points become places, the rest lines and areas; no more KML options); OwnTracks regions go to "OwnTracks ▸ Regions", the phone Timeline's labelled places to "Google Maps ▸ Labeled places"; new Saved places / Starred lists get a star.
- **API:** `GET /tags` (with counts), `GET /tags/:id/geojson`, notes CRUD, `/features`, `POST /styles`; `/maps`, `/library` and `/layers` are gone ([06](06-api.md#collections-places-notes-lines--areas)).
- **Web:** the map's left panel has Tracks and Collections only, the right panel Places & notes and Visits & trips; the Places and Library pages became **Collections** (`/collections`) with places, notes, and lines & areas ([11](11-web-frontend.md#map)).
- **Your first look (2026-12-07):** "custom maps" read badly, so they're **collections** (`/collections`); timed imports (Strava, FIT, TCX, timed GPX) stay tracks. Markers are drawn per shape and colour at 4× with their own white outline (the tinted SDF stars looked soft, with a white blob from the halo). Folders in the map panel are headings that fold away with "Show all / Hide all", not a second tickbox. Popups, hover cards and the right-click menu share one card style that follows light and dark mode; right-click offers add a place, add a note and copy coordinates, and the place and note dialogs say where they are.
- **Markers like My Maps (2026-12-07):** a coloured disc with a white symbol, a teardrop pin, or a dot, each with a darker rim and a soft shadow, drawn at the screen's pixel density and final size (1:1, so they stay sharp on 1× screens). 25 markers, the symbols from Google's Material Icons (Apache 2.0); a grid picker shows them in the collection's colour. My Maps icons come across on import (re-import a My Maps file to bring them to pins already imported). Markers now load through MapLibre's missing-image resolver, which fixed them not appearing on first load. Maps are flat: no tilting into 3D. Markers draw above tracks (collection lines and areas stay beneath), are smaller zoomed out, and a click on a marker over a track opens the marker. A place or note can only be taken out of a collection while it's in another (the popup's Collections menu; bulk "Remove from" keeps the rest and says so); out of its only one, delete it instead. Hovering a track only snaps to a point within 24 px of the cursor, so the middle of a long jump no longer leaps to a fix far away.
- **Left over:** the phone (collection picker for places and notes, styles, lines and areas) is the phone catch-up; renaming a line or area is a smaller leftover.

Planned scope:

1. **Data and imports:** collections get a description; layer lines/areas move into collections (migration); `maps`/`map_items` go. My Maps files, untimed GeoJSON/KML/GPX and OwnTracks regions each become a collection (in a folder per source); Google lists, saved places and reviews already are. Everyone gets a "My places" collection.
2. **API:** one GeoJSON per collection (its points, lines and areas); collection CRUD stays on `/tags` (folders on `/tag-groups`) with counts for lines and areas.
3. **Map page:** docked, minimisable left panel (Tracks: rows, colour by, visits & trips switch; Collections: by folder, with a picker) and right panel (Places / Visits & trips tabs); map controls at the map's right edge; what's on is browser state.
4. **Collections page** (from the Places page): folders, collections, their contents; edit, merge, move, show on map. The Library page goes.
5. **Done when:** a My Maps file, a Google list and your own places each show as one collection, can be ticked on the main map from one place, and the panel has no other sections.

### 3e. Tracks, timelines and devices in one place (dropped 2026-12-08)

Dropped: the tracks / collections split and the map page from 3f settled how tracks are shown (the map calls them tracks), devices keep their own page, and the account overview isn't wanted for now. What was planned:

- **One word:** "Tracks" everywhere (the map's Timelines section becomes Tracks; "timeline" stays the name of the date bar at the bottom).
- **Devices fold into the Tracks page:** a track recorded by a phone shows its device inline (status, last seen, battery, app version), with pair / re-pair / revoke in its menu. "Add device" lives on the Tracks page and creates the device and its track as now. The Devices page goes.
- **Account overview** (asked 2026-12-05): an "All tracks" view on the Tracks page like a track's contents, across your own tracks: points, visits and trips, places visited, workouts, days with data, and per year: days, distance, moving time and distance by mode (from `track_days.modes`). Parallel tracks would double-count distance, so each day counts the track with the most distance that day.
- **Done when:** a phone's status and pairing are reachable from its track, and the overview's yearly distance matches the sum of the busiest track per day.

### Cleanup (2026-12-08)

A review of the docs against the code, and of the code for clarity, before new features. One PR each:

- **`sync_fixes`:** editing a place or note on the phone no longer takes it out of its collections or drops its import ids and place; `KEEP_VERSIONS` is read (it was fixed at 2); changing a user's timezone re-processes their tracks; live dots keep their track colour on ranges over 3 days; the processing page shows an error instead of loading forever; pairing a different device pulls everything afresh.
- **`fresh_schema`** (v0.4.0): a fresh database from two migrations, and collections named as collections in the tables, API, phone sync and importers ([ADR 0021](adr/0021-fresh-start.md)); the unbuilt `cell_months` and integrations tables wait for steps 6 and 7. Upgrading from 0.3 means a new database and a reinstalled phone app ([14](14-deployment.md#upgrading-from-03)). With it, a per-client rate limit on login, setup and pairing, and `TRUST_PROXY` taking the proxies' addresses ([05](05-auth-and-permissions.md#threat-notes)).
- **`cleanup_pass_2`:** the web app arranged by what it shows (map, tracks, collections, devices, imports, processing, admin, auth) with pure helpers in `lib/` and every query key in one place ([03](03-repo-structure-and-conventions.md)); dead code gone; database checks on every enum-like column; `devices.cert_pin` dropped until pinning is built; live ingest and imports write points through one insert; these docs brought in line with the code.
- **`server_cleanup`:** one set of SQL helpers (`db/sql.ts`: time conversion rounded in SQL, the sync bump, transactions, paging) instead of a copy per module, and the JavaScript rounding they needed gone; `normaliseConfig` in the pipeline for untrusted processing settings (the processing route and imported tracks); the default place radius and the clock-skew allowance as shared constants; one distance formula (the pipeline's); imports find folders and collections by name whatever the case, like the API; the import run request shape-checked like other bodies instead of with zod, and a fallback target can't ask for a new track; unused exports and client methods removed.
- **`release_dispatch`** (2026-12-22): a release is started by hand on `main` with its version (Actions → Release → Run workflow, or `gh workflow run release.yml -f version=X.Y.Z`), and the workflow creates the tag on the commit it built, once the image and APK have built, instead of building whatever tag was pushed ([ADR 0019](adr/0019-tag-driven-releases.md#amendment-2026-12-22-started-by-hand-the-workflow-makes-the-tag), [14](14-deployment.md#releases)).
- **Fix-ups (2026-12-25):** on the phone, Back with the day sheet open closes the screen in view (Settings, an editor, the debug log) rather than the sheet beneath it; the health checklist no longer warns about an old fix while the phone is still (it records none then); fitting a day keeps tracks clear of the buttons on the left too; Settings names the mode as its picker does (Saver, Auto, Precise). A **Daily** upload policy replaces the `interval` one the app never offered. These docs brought in line with the map as the home screen ([07](07-mobile-app.md)).
- **Track data** (`track_data`, 2026-12-26): battery, network and sensor values moved off `points` into `device_readings`, and heart rate, cadence and power into the user's own `health_records` ([ADR 0022](adr/0022-fixes-readings-and-health.md)); `POST /ingest/readings` and `/ingest/health` ready for the phone; a **Health data** page; workout files keep sensor values recorded without a position; the point popup shows the nearest readings, and opens the fix you clicked (it showed the earliest within an hour).
- **Sharing** (`share_fields`, 2026-12-26): shares are read-only, and show position, time, speed, altitude and heading plus what you tick, from one default or per share ([ADR 0023](adr/0023-read-only-shares.md)); the live stream follows a change at once (someone you stopped sharing with kept getting positions until they reloaded).
- **Hardening** (2026-12-26), after a review of what someone without an account can do: JSON bodies are read only for signed-in callers (16 KB on the open routes) and never compressed, so tiny requests can't stall the server; password guesses at one account go one at a time, without keeping the owner out; `TRUST_PROXY` is off by default; the phone names the server and asks before pairing ([05](05-auth-and-permissions.md#threat-notes)).
- **Phone sensors** (`phone_sensors`, 2026-12-26; needs a preview build and testing on the phone): **Settings → What this phone sends** chooses battery, network and air pressure (with each fix, and every 15 min while still), and steps and heart rate from Health Connect with their sources ([07](07-mobile-app.md#what-the-phone-sends)). Upgrade the server first: an older one takes only the fixes. The app now needs Android 8.
- **API and data model docs** (2026-12-26): [06](06-api.md) and [04](04-data-model.md) rewritten to be read, and checked against the routes and schema.
- **True-up** (`true_up`, 2026-12-29): a review of the data model against what Outside stores and will store ([04](04-data-model.md#where-each-kind-of-data-goes)), then removing what wasn't used, and lines that keep their detail. Nothing you imported is deleted. Every track is re-processed when the worker starts (pipeline 4). The server and the app can be upgraded in either order: each ignores what the other no longer sends.
  - **Gone:** everything that showed Google's visits and trips (on the map, the Visits & trips tab and switch, their popups and colouring by activity; the importer still stores them, to fit with our own later); a track's icon and `ha_publish`; the `ha`, `vehicle` and `manual` track types (any such track became an import); a note's place; a day's moving time and travel modes; `POST /tracks`; the `/places` and `/library` redirects; raw placeholder versions; leftovers for 0.3 apps. Migration `0003_true_up`.
  - **Stays:** every importer, with the workouts table, the `watch` preset, cadence and power that Strava, FIT and TCX need; processing and its editor; track export and import (older files still import); `tracks.origin_key`, as metadata.
  - **Lines keep their detail:** a day's line is stored and served at full detail for every range ([ADR 0009](adr/0009-day-summaries-lod.md#amendment-2026-12-29-one-line-per-day-at-full-detail)), instead of simplifying to about 30 m past a week and 200 m past 120 days (a highway loop ramp became a few chords). Processing keeps short loops between two visits to the same place as a trip, and smoothing moves no point more than 10 m (`maxShiftM`), so turns aren't cut. Still to check on your data: which filter leaves the gaps and straight jumps you see (from the processing editor's flags on an exported day), and how long a year and every year take to draw on the web and the phone.
- **Still to come:** `server_modules`, `web_split_pages`.

### 4. Processing + editor (built 2026-12-03; tuning on your known-bad days is yours)

Status: built. Pipeline unit tests (stages, chunked runs, config, live filter, anonymisation) and server tests (full and incremental runs, versions, rollback, pruning, overrides, the live filter, `/points` processed vs raw) pass. Checked against the reference Google export on a test server: the 1.75M-point track processes in about 100 s, keeping 94% of points. What's left is the done-when: tune your known-bad days in **Tracks → Processing** and export them as fixtures.

Differences from the plan ([09](09-processing.md#as-built-step-4)):

- Day lines and place matching run in PostGIS after the pipeline, not as `lod`/`places` stages. **`cell_months` moved to step 7**, where the heatmap and fog of war use it.
- Incremental runs reuse the 30 s dirty tick; pipeline upgrades are picked up when the worker starts (no cron job).
- Fixtures are exported anonymised (neutral origin, 2020 dates).
- Not built, and dropped on 2026-12-26: saving custom presets and `DELETE /tracks/:id/points`. Exporting processed tracks was dropped: a track export carries raw points and settings, and the receiving server re-processes ([ADR 0020](adr/0020-track-export-format.md)).

Planned scope:

- `@outside/pipeline` stages, presets, the live filter, `PIPELINE_VERSION`.
- The `process` queue: incremental + full re-run, versions, overrides, pruning, activate.
- `track_days` generation (`cell_months` moved to step 7).
- Processing editor (Web Worker preview, charts, inspector, diff, overrides, fixture export).
- **Done when:** the known-bad days are fixed by tuning, and they're committed as fixtures.

### 5. Timeline, range views & playback

**Partly built early (2026-12-02):** day summaries from raw points (one `raw` version per track, rebuilt by the worker after imports and every 30 s after live uploads; lines break at gaps over 1 h and jumps faster than 300 m/s), `GET /lines` (LOD auto) and per-track `GET /days`, the timeline bar (histogram + range brush, presets, zoom/pan) and range rendering on the web map. On the reference export: 2,899 days built in ~16–40 s; a year of lines in 37 ms, all 14 years in 170 ms. Still to do here: playback, the day timeline view, colour options, mobile, and Redis caching of `/lines`. Summaries now come from processed versions (step 4).

- `/days`, `/lines` (EWKB → arrays at full detail since 2026-12-29, bbox, cache), `/segments`, `/activities`.
- Time picker (including multi-month), calendar heatmap (built on web and phone, 2026-12-22), histogram (the phone's by week, in its day sheet, built 2026-12-22), colouring options, progressive multi-year loading.
- Playback on web and mobile, the day timeline view, `lines_cache` on mobile.
- **Lots of detail at once** (user, 2026-12-02): show raw points as well as lines over long ranges, efficiently. Lines by LOD when zoomed out; individual points only in view and at high zoom, served per tile or bbox rather than per day, so a dense year stays smooth.
- **Timeline UX** needs a rethink here (user, 2026-12-02): the day timeline and the time picker are the places to improve.
- **Done when:** "all of 2019" and "Nov–Jan" load within the [performance budget](10-timeline-and-playback.md#why-precomputed-day-summaries) and play back smoothly.

### 6. Home Assistant

- MQTT integration plus discovery push for `ha_publish` tracks. This half comes first (2026-12-26): Outside sends chosen data to HA.
- HA integration: entity mapping, WebSocket live pull, backfill import, zones → places.
- **Done when:** HA presence works from Outside's `device_tracker`, and a car or companion-app entity appears as its own track.

### 7. Life-map extras

- Places polygons (the draw tool for lines and areas moved [up](#where-things-stand-2026-12-26)), folders as filters, place suggestions.
- Overlay layers (upload, style, toggle): mostly done by collections in step 3f (import a file, style, tick on the map); raster overlays remain.
- Heatmap and fog of war, with `cell_months` (H3 res 7 and 9) built from processed points (moved from step 4).
- Stats page:
  - distance by mode per year;
  - countries, regions and cities visited (reverse-geocoded from cells; needs a boundary dataset, see open questions);
  - most-visited places.

## Ideas

Not committed; collected so they don't get lost.

- **Elevation / speed profile panel** for a track (charts along the selected range, hover linked to the map marker; climb and descent, max speed, low and high altitude). Dropped from 3c: colouring by speed or elevation covers most of it.
- **Activity Recognition Transition API** in `outside-tracker`: cheaper `auto` mode switching, and on-device activity labels for mode classification.
- **Map matching** for vehicle trips (self-hosted OSRM or Valhalla) to snap to roads.
- **Train and bus detection** using OSM rail and bus-route geometry close to the trip line.
- **Self-hosted vector tiles** (Protomaps PMTiles regional extract served by the server). Removes the external dependency and allows **offline map regions** on mobile.
- **Server-rendered fog mask** raster tiles if client-side fog struggles at huge scales.
- **Vector tiles for points** (PostGIS `ST_AsMVT`, served per z/x/y and cached) if bbox queries can't keep dense multi-year point views smooth at high zoom.
- **Geotagged photos** imported as notes (pictures on notes are [planned](#where-things-stand-2026-12-26)).
- **Metric charts** for activities (HR, cadence, power over time and distance), and live gauges during playback.
- **"On this day"** notifications and memories.
- **Live location sharing** between users (partner) on the map.
- **Geofence events** (enter/leave places) as HA events or webhooks.
- **Trip auto-naming** ("Home → Work", "Weekend in Blue Mountains").

## Open questions

| #   | Question                                                                                                                                   | Default until decided                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| 1   | Keep OpenFreeMap for vector tiles, or self-host PMTiles?                                                                                   | OpenFreeMap (configurable)                                           |
| 2   | Which boundary dataset for the countries and cities stats? (Natural Earth for countries; OSM admin boundaries for cities)                  | Natural Earth countries only                                         |
| 3   | Should admins be able to see all users' tracks, or only shared ones?                                                                       | Only shared ([05](05-auth-and-permissions.md#roles-and-permissions)) |
| 4   | How many old processing versions to keep per track?                                                                                        | 2 (`KEEP_VERSIONS`)                                                  |
| 5   | Bee-Queue maintenance risk: if it becomes a blocker, switch to BullMQ ([ADR 0004](adr/0004-bee-queue-and-node-cron.md))                    | Bee-Queue                                                            |
| 6   | Exact semantics of Google exports (Saved Places property names, on-device Timeline fields): verify against your real exports during step 3 | As documented in [08](08-importers.md)                               |
| 7   | Retain sent fixes on the phone for 30 days, or longer for offline history?                                                                 | 30 days                                                              |
