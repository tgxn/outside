# 08: Importers

Importers turn external files into Outside data: points, segments, activities, places, notes, and collections' lines and areas. They're pluggable modules in `@outside/importers`, run as worker jobs, and driven from the web **Imports** page.

## Interface

```ts
// packages/importers/src/types.ts (abridged)
export interface Importer {
  id: string; // 'google-records', 'fit', ...
  label: string;
  produces: ImportRecordKind[]; // points | segments | activities | places | features
  sourceType: TrackSourceType; // suggested type for tracks it creates
  howTo: ImporterHowTo; // where to get the files; shown on the Imports page
  options?: ImporterOption[]; // simple form fields: string | number | boolean | enum
  detect(file: FileProbe, all: readonly FileProbe[]): number; // 0..1 from name + first 64 KB
  analyse(files: ImportFile[], ctx: ImportContext): Promise<ImportAnalysis>; // dry run
  run(files: ImportFile[], sink: ImportSink, ctx: RunContext): Promise<void>;
}

export interface ImportSink {
  trackSettings(sourceKey: string, s: TrackSettings): Promise<void>; // colour, processing, overrides… (new tracks only)
  points(sourceKey: string, batch: IngestPoint[]): Promise<void>;
  segments(sourceKey: string | null, batch: NormalisedSegment[]): Promise<void>; // null → the run's default track
  activity(sourceKey: string, a: NormalisedActivity): Promise<void>;
  places(batch: NormalisedPlace[]): Promise<void>; // de-duplicated; `collections` ({ folder, collection }) are created on demand
  features(target: CollectionTarget, batch: GeoFeature[]): Promise<void>; // an untimed file's collection (below)
  unresolved(label: string, reason: string): void; // e.g. a saved place without coordinates
  rejected(reason: string, detail?: string): void; // malformed record
}
```

The contract types the web sees (`ImporterInfo`, `ImportAnalysis`, `RunImportRequest`, `ImportDto`, `ImportStats`) live in `@outside/shared`.

- **`sourceKey`** is the importer's own identifier for a device or source inside the file (`google:deviceTag:<n>`, `owntracks:<user>/<device>`, `fit:<manufacturer>:<serial>`). The user maps each key to a track. Keys are recorded in `track_origins`, so re-importing a newer export finds the same tracks automatically, even across importers (Semantic History visits land on the track Records.json created for the same phone).
- **Parsers stream** where files can be large: Records.json (1.35 GB in the reference export) goes through `stream-json`; `.rec` and CSV files are read line by line. Small formats (KML, GPX, TCX, FIT) are parsed whole, one file at a time.
- **Edge validation:** every point passes `checkIngestPoint` (the same check as live ingest) before it's written. Importers drop out-of-range optional fields (a heading of −1, a negative speed) instead of rejecting the point. Bad records are counted, and the first 20 are sampled into `stats.rejectedSamples` ([ADR 0013](adr/0013-validation-at-edges.md)).

## Grouping sources into tracks

Importers can ask the analysis to **suggest groups** of sources that hand off (Google Records.json does; [ADR 0015](adr/0015-import-source-grouping.md)). Each source in the analysis carries `dayRuns` (its days with points) and `group`; the Imports page shows them as a source timeline. Untimed files don't have sources: they go into a **collection** through `sink.features(...)` (below; the KML importer makes one per My Maps file).

### Sources that hand off

**What the data looks like.** The reference Google export has 39 `deviceTag`s. Before 2019 Google recorded nothing else about the device: no model, no OS version, no phone or tablet flag. Only the 4 newest devices have `formFactor`, `platformType` and `osLevel`, and Settings.json names 3 of them. But the tags mostly **hand off**: one ends the day the next begins. A few run in parallel (a tablet, a second phone, or an old phone still reporting from a drawer).

**Suggested groups.** During analysis each source records the days it has points on (`dayRuns`; the analysis builder does this for every importer). A generic step then suggests groups:

1. Sort sources by their first day.
2. For each source, find the groups it could continue: groups whose days overlap the source's on at most `max(2, 2% of the source's days)` days, and which don't extend past the source's start by more than that.
3. Join the candidate that ended most recently (the latest handoff). If there is none, start a new group.
4. Name a group after its newest named device (Settings.json), otherwise “Google phone <first year>–<last year>”.

On the reference export this turns **39 sources into 3 groups** (1,746,538 points from 20 sources over 2009–2023; 566,045 from 13 over 2015–2022; 178,255 from 6 over 2016–2023). The second and third are chains of devices that ran in parallel with the main one; the current phone lands in the third because it overlapped the previous one for about three months. That's why the suggestion is **visible and editable**, not silent.

**On the Imports page.** The sources table is a **source timeline**: one bar per source along a shared date axis, coloured by group, ordered by start date. Each group is one row of settings (a new track with a name, an existing track, or skip). Sources can be moved between groups, split out into their own, or skipped; moving one into a group it overlaps warns with the number of overlapping days (points from both devices would interleave). The run's “only from / until” filters trim an overlap. Groups apply across sections of one import: Semantic History visits keyed by the same `deviceTag` follow their Records.json source.

**Run and storage.**

- A `SourceTarget` of `kind: "new"` may carry a `group` id; sources with the same group share one new track.
- A track can have **several origin keys**: `track_origins` (`owner_id`, `origin_key`, `track_id` FK → tracks, cascade; PK `(owner_id, origin_key)`). A re-import resolves every source key through it, so it finds the grouped track again. Sending a source into an **existing** track records its key too, so the next import of the same export needs no mapping. `tracks.origin_key` stays as the informational “created from” key.
- **Visits without a device** (Semantic History segments Google didn't tag): the `attachByTime` option, on by default, attaches each to the track this import touched that has points within an hour of it; otherwise it's skipped and counted as unresolved, or sent to an existing track you pick ([ADR 0016](adr/0016-tracks-hold-points.md): no new track for them).
- Points from grouped sources keep their source key in `extra.source`, so a later split or a per-device question stays answerable.
- **Existing tracks are never merged.** Grouping only decides where an import's own sources land, and undo still removes exactly what the import wrote. A device still owns exactly one track.

## Registry and zip dispatch

`registry.ts` lists every importer. Each file goes to the importer whose `detect()` scores it highest (at least 0.5); files nobody claims are listed as **unrecognised** on the Imports page. The files one importer claims form a **section**, and the user reviews each section separately. Order matters: sections run in registry order, so Records.json creates device tracks before Semantic History attaches visits to them.

**Zips are extracted once**, during analysis, into `DATA_DIR/uploads/<importId>/x/` (zip-slip and size checked); importers then only ever see plain files. A Takeout zip, a Strava export or a zipped OwnTracks store therefore needs no special handling. KMZ is the exception: the KML importer opens it itself. `detect()` sees every file, so the Strava importer can claim `activities/*.fit` only when an `activities.csv` sits next to them.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> uploaded: POST /imports (stream to DATA_DIR/uploads/id)
  uploaded --> analysing: analyse job
  analysing --> ready: Analysis stored
  analysing --> failed
  ready --> running: POST /imports/id/run (mapping + options)
  running --> done
  running --> failed
  running --> cancelled: POST /imports/id/cancel (takes back what it wrote)
  analysing --> cancelled
  ready --> cancelled
  cancelled --> ready: POST /imports/id/retry
  done --> undone: DELETE /imports/id/data
  failed --> undone
  cancelled --> [*]: DELETE /imports/id
  undone --> [*]: DELETE /imports/id
```

- **Upload.** busboy streams to `DATA_DIR/uploads/<importId>/files/` (folder paths are kept, so a dropped folder keeps its structure) and records a `sha256` per file; the total is capped by `UPLOAD_MAX_BYTES`. Admins can instead pick a file or folder in `DATA_DIR/inbox/` (for huge exports copied onto the server); symlinks placed there are followed, `..` is not. Inbox files are hashed by the analyse job. The web warns if a file with the same `sha256` was imported before.
- **Analyse.** A worker job extracts zips, splits the files into sections and calls each importer's `analyse()`. Results go in `imports.analysis` (`{ sections, unrecognised, fileIndex }`), with `existingTrackId` filled in where a `sourceKey` is already in `track_origins`. A section that fails to parse keeps its error; the others can still run.
- **Run.** Records stream into the sink (`apps/server/src/modules/imports/sink.ts`), which:
  1. resolves each source to a track: an existing one you picked, the track `track_origins` has for that key, or a new one (named and typed as the analysis suggested, unless the run says otherwise);
  2. writes points in batches of up to 5,000 with one `INSERT … SELECT FROM unnest(…) ON CONFLICT (track_id, ts) DO NOTHING`, the same statement shape as live ingest (simpler than `COPY` into a temp table, and fast enough: 2.5 M points in about 2.5 minutes);
  3. de-duplicates segments (`UNIQUE (track_id, kind, start_ts)` for imported ones), activities (`UNIQUE (track_id, external_id)`), places (by Google place ID, else source + name + position; a place seen again only gains collections) and lines/areas (the same geometry and properties already in that collection);
  4. stamps `import_id` on every row it creates, and gives places, collections and folders a fresh sync `seq` so phones pull them;
  5. applies the run's `from`/`to` filter, counting what it drops.

  Progress is written to `imports.progress` at most once a second and sent as the `import` SSE event, to the import's owner only. The tracks a run touches and creates go into `imports.stats` as soon as it touches them, so a run cut short can still be rolled back.

- **After run.** Point counts and first/last times are recomputed for every touched track, each gets a **full re-run** processing job, and the stored files are deleted.
- **Cancel.** Sets `job:cancel:<importId>` in Redis; the job checks it when it starts and then every second. A cancelled **run takes back what it had written** in the same job (phase `cancelling`, then the same clean-up as undo), so a cancelled import never holds data. It keeps its files and analysis, and from there it can be **tried again** (back to `ready`, with the last run's choices offered in the form; back to analysing if it was cancelled before analysis finished) or **deleted**. If that clean-up fails, the import ends `failed` with the error, and undo can be asked for. Imports cancelled before this behaviour kept their partial data (`stats` set): those still need undoing.
- **Undo** (a worker job): deletes the import's points, segments, activities and lines/areas (and any others in collections it made), and **soft-deletes** its places, notes, collections and folders with a new `seq` so phones remove them too. Tracks the import created that are now empty (and have no device) are deleted; the other tracks it touched get their stats refreshed and a full re-run. A point that a later import also contained is removed too, because only the first import that wrote it owns it. If undo fails, the import keeps its status with the error, and undo can be asked for again.
- **Delete** removes the record and any files it kept. Only for an import that holds no data: undone, cancelled, or failed before it ran. Its soft-deleted places and collections stay as tombstones for sync, with `import_id` cleared.
- **Restarts.** The worker re-queues an import job whose worker went away (Bee-Queue's stalled-job check, every 30 s), and when it starts it queues again the job of any import left half-way (`uploaded`, `analysing`, `running`, or an `undo…` phase) whose job is gone altogether. Analyse and undo simply run again; a run whose phase is no longer `queued` was cut short, so it clears what it wrote first and starts over.

Imports are **idempotent**. Importing the same files twice gives `duplicates` rather than double data: with the reference export, a second run of Records.json reported all 2,490,835 points as duplicates and created no tracks.

**Memory** stays bounded however large the file: a full 1.35 GB Records.json import ran with the server's heap capped at 160 MB (peak RSS 241 MB, API and worker in one process).

## Imports UI (web `/imports`)

0. **What can I import?** A table built from each importer's `howTo`: where to export the files from, which ones to pick, and whether the format has been checked against a real export.
1. **Drop zone.** Drop files, folders or zips; several at once. Shows upload progress. Admins also get an inbox picker.
2. **Analysis card**, one per detected importer:
   - the format and confidence (with an override dropdown);
   - a table of detected sources: label, point count, date range, and a target selector (_new track_ with name, type and colour / _existing track_ / _skip_);
   - a preview map of the sample;
   - warnings;
   - an options form generated from the importer's `options` (for GPX and GeoJSON this includes the choice between **track points** and **collection**);
   - a picker for records without a device of their own (Semantic History visits Google didn't attribute);
   - **only from / only until** dates for the whole run.
3. **Run.** Live progress bar and row counts, with a cancel button (cancelling removes what the run has added so far).
4. **History.** Past imports with status, stats (inserted, duplicates, rejected), the tracks they touched, links to view the imported range on the map, and per import: **Undo** (with confirmation) while it holds data, **Try again** for a cancelled one, and **Delete** once it holds none.

## Importer catalogue

Format notes reflect known export formats. **Checked** marks formats verified against a real export (the Google Takeout used during step 3); the others were built from published descriptions and synthetic fixtures, and show as “unverified” on the Imports page until someone imports a real file.

| Importer                 | Where to get the files                                                    | Status     |
| ------------------------ | ------------------------------------------------------------------------- | ---------- |
| `google-records`         | Takeout → Location History: `Records.json` + `Settings.json`              | Checked    |
| `google-semantic`        | Takeout → Location History: the `Semantic Location History` folder        | Checked    |
| `google-saved-lists`     | Takeout → Saved: one CSV per list                                         | Checked    |
| `kml`                    | Takeout → Maps (My Maps): `.kmz` per map; Google Earth; other map apps    | Checked    |
| `google-timeline-device` | Phone: Settings → Location → Timeline → Export (`Timeline.json`)          | Unverified |
| `google-maps-places`     | Takeout → Maps (your places): `Saved Places.json`, `Labeled places.json`… | Unverified |
| `owntracks-rec`          | A copy of the recorder's `store/` (`rec/` and `waypoints/`)               | Unverified |
| `gpx`, `tcx`, `fit`      | Garmin Connect, watches over USB, Komoot, Wahoo, Coros, Suunto…           | Unverified |
| `strava-export`          | strava.com → Settings → My Account → Request your archive                 | Unverified |
| `geojson`, `csv-points`  | GIS tools, logger apps, spreadsheets                                      | Unverified |
| `outside-track`          | Another Outside server: Tracks → **Export**                               | Checked    |

### Outside track exports (`outside-track`)

Moves a track from one Outside server to another ([ADR 0020](adr/0020-track-export-format.md)). The file is what `GET /tracks/:id/export` writes ([06](06-api.md#track-export)); drop one file per track (`.json`, or `.json.gz`) on the Imports page.

- **Detection:** a JSON file that starts `{"format": "outside-track"`. A newer `version` than the server reads is refused with a message to update the server; unknown members are ignored.
- **Reading:** one streaming pass per file (`jsonMembers`): the header and settings first, the points last, so memory stays flat for any size. A truncated file fails to parse and the section shows the error.
- **Sources:** one per file, keyed `outside:track:<original track id>`, labelled with the track's name and suggesting its type. The key finds the track an earlier import of the same track made; on the server that exported it, the original track (the analysis shows it as the existing track).
- **Records:** points go through `checkIngestPoint` like every importer's (an unknown `src` or `net` is dropped, not the point; `extra` is kept whole). Phone `readings` and `health` records come as they are; heart rate, cadence and power that older files keep on their points (`metrics`) become a series per workout, or per UTC day outside any. Activities keep their `externalId`, so they de-duplicate; visits and trips keep their visited place whole (de-duplicated by Google place ID, or source, name and position).
- **Settings:** before any data, the importer calls `sink.trackSettings()` with the file's colour, processing config, origin keys and overrides (older files' `icon` and `haPublish` are ignored, and a source type this server doesn't have, such as `vehicle`, becomes `import`). The sink applies them only to a track this run creates: a track that already existed keeps its own settings and gains only data. Origin keys already routed to another of your tracks are left alone. The analysis warns when the files carry overrides, since choosing an existing track leaves them out.
- **Checked** by a server round trip (`apps/server/test/track-export.test.ts`): export, import on another account, export the copy, and the data is identical; importing again adds nothing.

### OwnTracks: one-time migration (`owntracks-rec`)

The plan: take a full, point-in-time copy of the recorder's `store/` directory while OwnTracks keeps running, then import it once.

- **Files:** `store/rec/<user>/<device>/YYYY-MM.rec`. Each line is `<ISO-8601 ts>\t<tag>\t<json>`. Keep only lines where `_type == "location"`.
- **Field mapping:**

  | OwnTracks                                                                               | Outside      | Note                               |
  | --------------------------------------------------------------------------------------- | ------------ | ---------------------------------- |
  | `tst`                                                                                   | `ts`         | seconds → ms                       |
  | `lat`, `lon`                                                                            | `lat`, `lon` |                                    |
  | `acc`                                                                                   | `acc`        |                                    |
  | `alt`                                                                                   | `alt`        |                                    |
  | `vac`                                                                                   | `vacc`       |                                    |
  | `vel`                                                                                   | `spd`        | **km/h → m/s**                     |
  | `cog`                                                                                   | `brg`        |                                    |
  | `batt`                                                                                  | `batt`       | a reading at the fix's time        |
  | `bs`                                                                                    | `chg`        | 2 or 3 → true, 1 → false           |
  | `conn`                                                                                  | `net`        | `w` → wifi, `m` → cell, `o` → none |
  | `t` (trigger), `m` (monitoring mode), `SSID`, `BSSID`, `tid`, `inregions`, `created_at` | `extra`      |                                    |

- **Sources:** `owntracks:<user>/<device>`, one track per device.
- **Waypoints:** `store/waypoints/<user>/<device>/*.json` (if present) → places with source `owntracks-waypoint`, in the collection "OwnTracks ▸ Regions".
- **Alternative source (not built):** the recorder HTTP API (`GET /api/0/list`, then `GET /api/0/locations?user=&device=&from=&to=&format=json`, paged by month). A store copy covers the one-time migration, so this is left until someone needs it.
- **Status:** built and tested with synthetic `.rec` files; the “done when” for step 3 still needs a real store copy.
- **The overlap problem:** the recorder already contains the Google history that was imported into it. Either:
  - import Google directly (which is richer, see below) and set `from` on the OwnTracks import to the date real OwnTracks logging began; or
  - import both into separate tracks and hide one.

  The analysis shows each source's date range to help choose.

### Google Takeout: `Records.json` (`google-records`)

- **Shape:** `{ "locations": [ … ] }`. Stream through `locations.*`.
- **Fields:**
  - `latitudeE7`, `longitudeE7` (÷ 1e7)
  - `timestamp` (ISO) or, in older exports, `timestampMs`
  - `accuracy`, `altitude`, `verticalAccuracy`
  - `velocity` (m/s), `heading`
  - `source` (`GPS`, `WIFI`, `CELL`, `UNKNOWN`)
  - `deviceTag`, `platformType`, `batteryCharging`
  - `activity: [{ timestamp, activity: [{ type, confidence }] }]`
- **Extra data to keep** (what the OwnTracks import probably lost):
  - **one source per `deviceTag`**, so separate phones over the years become separate tracks;
  - `source` → `points.source`;
  - the top `activity` type and confidence → `points.activity` / `activity_confidence`. These later act as ground truth for mode classification;
  - `velocity` and `heading`.
- **Sources:** `google:deviceTag:<n>`; locations without a tag go to `google:records`.
- **Checked against a real export** (2009–2023, 1.35 GB, 2,490,838 locations):
  - **39 devices.** `Settings.json` (`deviceSettings[].devicePrettyName`) names only the devices still registered (3 of 39), so include it in the upload; the rest are named “Google device <n>”.
  - **`source` comes in both cases** (`GPS`/`gps`, `WIFI`/`wifi`, `CELL`/`cell`, `network`, `UNKNOWN`, `manual`) plus `VISIT_ARRIVAL`/`VISIT_DEPARTURE`. Values are lower-cased; anything that isn't a point source becomes `unknown`, with the raw value kept in `extra.googleSource`.
  - `formFactor`, `deviceDesignation` (when not `UNKNOWN`) and `placeId` go to `extra`; wifi scans (`locationMetadata`, `activeWifiScan`) and `inferredLocation` are dropped.
  - Old exports store some E7 values as unsigned 32-bit; values beyond ±90/±180 are wrapped back.
  - Performance: analysis about 1 minute, import about 2.5 minutes.

### Google Takeout: Semantic Location History (`google-semantic`)

- **Files:** `Semantic Location History/<YYYY>/<YYYY>_<MONTH>.json` → `{ "timelineObjects": [ { placeVisit } | { activitySegment } ] }`.
- **`placeVisit`:**
  - `location` (`latitudeE7`, `longitudeE7`, `placeId`, `name`, `address`, `semanticType`)
  - `duration` (`startTimestamp`, `endTimestamp`)
  - `placeConfidence`, `visitConfidence`, `otherCandidateLocations`, `childVisits`

  → `segments(kind=stay, source=import)` plus a **place** (source `google-visit`, `externalIds.googlePlaceId`), de-duplicated by place ID.

- **`activitySegment`:**
  - `startLocation`, `endLocation`, `duration`, `distance`
  - `activityType` (`WALKING`, `CYCLING`, `IN_PASSENGER_VEHICLE`, `IN_BUS`, `IN_TRAIN`, `FLYING`, …), `confidence`, `activities[]`
  - `waypointPath.waypoints[]`, `simplifiedRawPath.points[]` (with timestamps), `transitPath`

  → `segments(kind=move, source=import, mode=…)`, with the waypoint path as geometry. Raw path points with timestamps can optionally become points.

- **Attribution (checked):** most visits and trips carry `location.sourceInfo.deviceTag` / `startLocation.sourceInfo.deviceTag`, so they attach to that phone's Records.json track automatically. In the reference export 15,167 of 32,631 had no tag; those attach to the track that was recording at the time, otherwise they're skipped (counted as unresolved) or sent to an existing track you pick ([ADR 0016](adr/0016-tracks-hold-points.md)).
- **Checked against a real export** (135 monthly files): 25 `activityType` values (from `WALKING` and `IN_TRAIN` to `SKIING` and `IN_GONDOLA_LIFT`); about a third of trips have no top-level `activityType`, so the most probable entry in `activities[]` is used; `UNKNOWN_ACTIVITY_TYPE` becomes `unknown`. About 40% of visits have no `name`: places are named by semantic type (“Home”, “Work”) or the first line of the address. `childVisits`, transit line and stops, and parking location are kept in `segments.stats`. Trip geometry prefers the timed `simplifiedRawPath`, then `waypointPath`, then start → end.
- Options: create places for visits (on by default; one per Google place ID), and import the raw-path points too (off by default; usually already in Records.json).

### Google on-device Timeline export (`google-timeline-device`)

Since 2024 Timeline lives on the device and is exported from Android (Settings → Location → Timeline → Export).

- **File:** `Timeline.json` → `{ semanticSegments: [], rawSignals: [], userLocationProfile: {} }`. Built from published descriptions; not yet checked against a real export. The export names no device, so everything goes to one source, `google:timeline`.
- **`semanticSegments[]`:**
  - `startTime` / `endTime` (ISO with offset), `startTimeTimezoneUtcOffsetMinutes`
  - **`visit`** (`topCandidate { placeId, semanticType, probability, placeLocation { latLng: "-33.86°, 151.20°" } }`) → stay segment + place
  - **`activity`** (`start.latLng`, `end.latLng`, `distanceMeters`, `topCandidate { type, probability }`) → move segment
  - **`timelinePath[]`** (`{ point: "lat°, lon°", time }`) → points (source `fused`, no accuracy)
- **`rawSignals[]`:**
  - `position { LatLng, accuracyMeters, altitudeMeters, source, timestamp, speedMetersPerSecond }` → points;
  - `activityRecord { probableActivities[], timestamp }` → nearest point's activity;
  - `wifiScan` is ignored.
- **`userLocationProfile.frequentPlaces[]`** (`placeId`, `placeLocation`, `label` HOME/WORK) → places (source `google-labeled`, the whole entry in `details`), in the collection "Google Maps ▸ Labeled places" like the Maps export's labelled places.
- **Coordinates:** parse `"lat°, lon°"` strings with a tolerant regex.
- **iOS variant** (array of `{ startTime, endTime, visit | activity | timelinePath }` with `"geo:lat,lon"` strings): detected and parsed by the same importer.

### Google Maps: places (`google-maps-places`, `google-saved-lists`)

| File (Takeout)                                         | Becomes                                                                                                                                                                                                                                |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Maps (your places)/Saved Places.json` (GeoJSON)       | Places, source `google-saved`, collection “Saved places” in folder “Google Maps”                                                                                                                                                       |
| `Maps/My labeled places/Labeled places.json` (GeoJSON) | Places, source `google-labeled`, collection “Labeled places”                                                                                                                                                                           |
| `Saved/<List name>.csv` (`Title, Note, URL, …`)        | `google-saved-lists`: folder “Google lists” with a collection per list; a place saved in several lists is in each. Coordinates come from the URL when it has them; otherwise the row is reported as `unresolved` in the import's stats |
| `Maps (your places)/Reviews.json` (GeoJSON)            | Places, source `google-review`, collection “Reviews”, review text in `notes`, rating in `external_ids`                                                                                                                                 |

- **Saved Places property names have changed between exports.** Older exports use `Title`, `Location.{Business Name, Address, Geo Coordinates}`. Newer ones use `location.{name, address}` and `google_maps_url`. Both are handled; not yet checked against a real file.
- Features with `[0, 0]` coordinates are unresolved and reported.
- **Saved-list CSVs (checked):** an optional list-name line comes before the `Title,Note,URL,Tags,Comment` header, followed by an empty row. `/maps/search/<lat>,<lon>` links carry coordinates; `/maps/place/<name>/data=…` links usually carry only a hex feature ID (no `!3d…!4d…`). `0,0` pins are skipped.
- **Lists and Saved Places.json are joined.** The second half of a feature ID (`0x…:0x<cid>`) is the place's CID, which `Saved Places.json` has too (`?cid=`), along with coordinates but no list names. When both are in one import, the list CSVs go to `google-maps-places` with the JSON, and each list row is matched to its saved place by CID (dropped pins, which have no CID, by their spot to ~10 m). A matched saved place goes into its lists' collections **instead of** “Saved places”, and the list's note. Rows without coordinates take them from the saved place, or from a review with the same CID. Only saved places that are in no list keep “Saved places” (and its star). Imported alone, the CSVs still go to `google-saved-lists`, and rows without coordinates are reported as unresolved.

### Watches and fitness trackers

Each file or workout becomes an **activity** on a per-device track (`source_type=watch`). Heart rate, cadence and power go to **your health data**, one series per metric under the workout's ID (`sink.health()`), including records without a position. Temperature and distance are readings on the track ([ADR 0022](adr/0022-fixes-readings-and-health.md)).

| Importer        | Format                                                                            | Fields                                                                                                                                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gpx`           | GPX 1.1 `trk/trkseg/trkpt` (`lat`, `lon`, `ele`, `time`) + `extensions`           | Garmin `gpxtpx:TrackPointExtension` (`hr`, `cad`, `atemp`), `power`. `metadata/name`, `trk/type` → activity name and sport                                                                                                                                                                                       |
| `tcx`           | Garmin TrainingCenterDatabase: `Activity[Sport]/Lap/Track/Trackpoint`             | `Time`, `Position.LatitudeDegrees/LongitudeDegrees`, `AltitudeMeters`, `DistanceMeters`, `HeartRateBpm.Value`, `Cadence`, `Extensions.TPX.{Speed, Watts}`. Laps go to `activities.stats.laps`                                                                                                                    |
| `fit`           | Garmin FIT (binary; `.fit` and `.fit.gz`) via `@garmin/fitsdk`                    | `record` messages: `timestamp`, `position_lat/long` (**semicircles × 180 / 2³¹ → degrees**), `enhanced_altitude`, `enhanced_speed`, `heart_rate`, `cadence`, `power`, `temperature`. `session` → activity stats and sport. `device_info` / `file_id.serial_number` → `sourceKey` (`fit:<manufacturer>:<serial>`) |
| `strava-export` | Strava bulk export zip: `activities.csv` + `activities/<id>.(gpx\|tcx\|fit)(.gz)` | Dispatches each file to the importers above. CSV supplies `Activity Name`, `Activity Type`, `Activity ID` (→ `external_id`). CSV rows without a file (manual entries) are skipped                                                                                                                                |

Sport names are normalised to the `activities.sport` set ([04](04-data-model.md#activities)): `run`, `ride`, `walk`, `hike`, `swim`, `ski`, `water`, `drive`, `fly`, `other`. Metric keys are normalised to `hr`, `cad`, `power`, `temp`, `dist`. Activities without an ID of their own get `external_id = <sport>:<start ms>` so re-imports are still no-ops. Tracks without timestamps, routes and waypoints in a GPX file go to a collection named after the file, in the "GPX" folder (waypoints become places there).

Polar, Suunto, Coros and Wahoo exports generally provide FIT or GPX, so they're covered by the importers above.

### Generic geo files

| Importer      | As track points                                                                             | As a collection                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `gpx`         | `trkpt` with time → points                                                                  | `rte` and tracks without time → lines; `wpt` → places                                                     |
| `kml` / `kmz` | `gx:Track` (`when` + `gx:coord`) → points                                                   | Placemarks: Points → places, LineStrings and Polygons → lines and areas, with `ExtendedData` → properties |
| `geojson`     | Point features with a time property (`time`, `timestamp`, `ts`; chosen in options) → points | Any other features → a collection named after the file, in the "GeoJSON" folder                           |
| `csv-points`  | Column mapping in options (`ts`, `lat`, `lon`, `acc`, …) → points                           | n/a                                                                                                       |

**KML / My Maps (checked):** one collection per file, named after the map's `Document/name`, in the "My Maps" folder (no options). Properties keep `name`, `description` (HTML stripped), `folder` and `color` (My Maps puts the colour in style IDs like `icon-503-DB4436-nodesc`; other files use `Style` colours, converted from KML's `aabbggrr`). Pins become places (source `kml`, the placemark's whole record in `details`, including its `styleUrl`), and lines and areas belong to the collection. The colour, and the icon where we have the same one, become the item's own style: My Maps icon codes (the number in `icon-1603-880E4F`) map to our markers in `MY_MAPS_ICONS` (`503`/`1899` pin, `1502` star, `1577` food, `1594` question, `1596` walk, `1602` bed, `1603` home; checked against real exports). Re-importing a file fills in what a place's own style doesn't already set, so pins imported before icons were kept get them; a line or area already in the collection (the same geometry) only gains new properties. The three reference My Maps files imported as 119 features.

**Untimed files become collections** ([ADR 0018](adr/0018-tracks-and-collections.md)): the sink's `features({ folder, collection, placeSource }, batch)` finds or creates the folder and collection, turns Point features into places in it (`source = placeSource`, name from `properties.name` or "Pin", notes from `description`, the whole record in `details`, `color` as the place's style), and stores other geometries as its lines and areas.

### Home Assistant history (`ha-history`, planned with step 6)

This doesn't use a file. It's the integration's **backfill** action ([13 Home Assistant](13-home-assistant.md#backfill)), built on the same sink, so undo and progress work the same way.

## Adding a new importer

**Keep everything the source gives.** Importers map the useful fields onto columns, and also keep the source's whole record: a place's in `NormalisedPlace.details` (stored in `places.details`, shown under the place's Details), with the source's own date in `ts` (`places.source_ts`: when it was saved, reviewed or labelled); a collection's line or area keeps it in its properties.

1. Create `packages/importers/src/<id>/index.ts` that implements `Importer`.
2. Add sample files under `test/fixtures/<id>/` and Vitest tests for `detect`, `analyse` and the records produced by `run`.
3. Register it in `registry.ts` (order matters if its sources should reuse tracks another importer creates). The web picks it up from `GET /importers` with no UI changes: the options form is generated from `options`, and the “What can I import?” table from `howTo`.
