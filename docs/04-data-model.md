# 04: Data model

What Outside stores and where. The schema itself is [`apps/server/src/db/schema/`](../apps/server/src/db/schema/); this page explains it.

| Where                               | What                                                                 |
| ----------------------------------- | -------------------------------------------------------------------- |
| **Postgres 17 + PostGIS**           | Everything that must last                                            |
| [Redis](#redis-keyspace)            | Sessions, queues and live positions: temporary, or rebuilt when lost |
| [Disk](#disk-data_dir) (`DATA_DIR`) | Import files, until the import has run                               |
| [The phone](#on-the-phone)          | What it hasn't uploaded yet, and a copy of your places and notes     |

What losing each would mean is in [01 Architecture](01-architecture.md#storage-responsibilities).

**Conventions** ([ADR 0005](adr/0005-ids-and-time.md)): IDs are `uuid` (UUIDv7) made by the application. Times are `timestamptz`. Geometry is WGS84 lon/lat (SRID 4326). Units are metres, m/s, degrees and %. Tables below leave out a plain `id`, `created_at` and `updated_at`; "→" is a foreign key.

## The idea

- A **track** holds one device's or source's location history. Its **raw data** (`points`, `device_readings`) is kept as it arrived.
- **Processing** reads raw data and writes a **version** of the track: cleaned points, visits and trips, day summaries. A version can always be rebuilt, so raw data is the only part that matters ([ADR 0006](adr/0006-durable-raw-data-and-versions.md)).
- **Health data** belongs to a person, not a track.
- **Collections** hold the places, notes, lines and areas you keep, separate from tracks.
- Whatever an **import** wrote carries its `import_id`, so it can be undone.

```mermaid
erDiagram
  users ||--o{ tracks : owns
  users ||--o{ devices : owns
  users ||--o{ health_records : owns
  users ||--o{ collections : owns
  users ||--o{ imports : runs
  devices |o--|| tracks : "records into (1:1)"
  tracks ||--o{ track_access : "shared via"
  tracks ||--o{ track_origins : "found by"
  tracks ||--o{ points : "raw"
  tracks ||--o{ device_readings : "raw"
  tracks ||--o{ activities : has
  tracks ||--o{ track_overrides : "corrected by"
  tracks ||--o{ segments : "imported visits, trips"
  tracks ||--o{ track_versions : "processed into"
  track_versions ||--o{ processed_points : contains
  track_versions ||--o{ point_flags : explains
  track_versions ||--o{ segments : "found visits, trips"
  track_versions ||--o{ track_days : summarises
  folders |o--o{ collections : holds
  collections }o--o{ places : "collection_ids"
  collections }o--o{ notes : "collection_ids"
  collections ||--o{ collection_features : "lines, areas"
```

## Tables at a glance

| Table                                         | One row is                                        | Kind           |
| --------------------------------------------- | ------------------------------------------------- | -------------- |
| [`users`](#users)                             | An account                                        | Account        |
| [`devices`](#devices)                         | A phone                                           | Account        |
| [`tracks`](#tracks)                           | A location history                                | Account        |
| [`track_access`](#track_access)               | A track shared with someone                       | Account        |
| [`track_origins`](#track_origins)             | An import source that belongs to a track          | Account        |
| [`points`](#points)                           | A location fix                                    | **Raw**        |
| [`device_readings`](#device_readings)         | The phone's battery, network, sensors at a moment | **Raw**        |
| [`health_records`](#health_records)           | A step count or heart-rate series                 | **Raw**        |
| [`activities`](#activities)                   | A recorded workout                                | **Raw**        |
| [`track_overrides`](#track_overrides)         | A manual correction                               | Your input     |
| [`track_versions`](#track_versions)           | One processing of a track                         | Derived        |
| [`processed_points`](#processed_points)       | A cleaned point                                   | Derived        |
| [`point_flags`](#point_flags)                 | Why a point was dropped or changed                | Derived        |
| [`segments`](#segments)                       | A visit or a trip                                 | Raw or derived |
| [`track_days`](#track_days)                   | One day of a track, simplified                    | Derived        |
| [`folders`, `collections`](#user-content)     | A folder of collections; a collection             | Synced content |
| [`places`, `notes`](#user-content)            | A place; a note                                   | Synced content |
| [`collection_features`](#collection_features) | A line or area                                    | Content        |
| [`imports`](#imports)                         | One import                                        | Record         |

### What deleting does

| Delete                  | Goes with it                                                                                                                                 | Stays                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| A track                 | All its data, shares and versions, **and its device**                                                                                        | Your health records            |
| A device                | Its token                                                                                                                                    | Its track and all data         |
| A collection            | Its lines and areas                                                                                                                          | Its places and notes           |
| A folder                | Nothing                                                                                                                                      | Its collections                |
| An import's data (undo) | Its points, readings, health records, segments, activities, places, collections, folders, lines and areas; tracks it made that are now empty | Tracks that hold anything else |

Places, notes, collections and folders are soft-deleted (`deleted_at`), so phones learn of it. Everything else is really deleted. There's no way to delete a user, only to disable one.

## Where each kind of data goes

Every kind of data Outside keeps has one home, decided by what it's about. A new kind goes in the first row that fits; if none does, it needs a decision (an ADR) before a table.

| Kind of data                                  | Where                                                      | Adding more of it                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A location fix                                | `points`                                                   | A source's extra fields go in `extra`                                                                                             |
| The phone or watch at a moment                | `device_readings.data`, by `METRICS` key                   | A `METRICS` entry, no migration                                                                                                   |
| A number about the person (steps, heart rate) | `health_records`: one value over a span, or a series in it | A `METRICS` entry and the metric's CHECK (a migration). Sessions with no single number (sleep stages) don't fit and need a design |
| A workout from a file                         | `activities`, with its points on the track                 |                                                                                                                                   |
| A visit or trip                               | `segments`: imported, or found by processing               | Imported ones are kept but not shown; the app shows processing's                                                                  |
| Something you keep: a place, note, line, area | `places`, `notes`, `collection_features`, in `collections` | Lines and areas have no name column or sync yet: drawing (step 3.1) and the phone (catch-up 1.1) add them                         |
| A place-detection circle (planned, step 3.2)  | A place (centre + `radius_m`) in a built-in collection     | `collections.system` gains a value, like `my-places`. Visits already link to places                                               |
| A picture or voice note (planned, step 3.3)   | Files under `DATA_DIR/media`, attached to a note           | Needs its design first                                                                                                            |
| Home Assistant, heatmap cells (planned)       | [Planned tables](#planned-tables)                          | Each with its step                                                                                                                |

## Accounts, tracks, devices

### `users`

| Column          | Type                | Notes                                                                        |
| --------------- | ------------------- | ---------------------------------------------------------------------------- |
| `username`      | citext UNIQUE       | Case-insensitive                                                             |
| `display_name`  | text NULL           |                                                                              |
| `password_hash` | text                | argon2id                                                                     |
| `role`          | text                | `admin` \| `user`                                                            |
| `can_upload`    | boolean             | May create devices and tracks, import and ingest. Admins always can          |
| `timezone`      | text, default `UTC` | IANA name. Decides where a day starts in `track_days`                        |
| `share_fields`  | text[]              | What their shares show by default ([ADR 0023](adr/0023-read-only-shares.md)) |
| `disabled_at`   | timestamptz NULL    | Set: can't sign in, and their devices get 403                                |

### `tracks`

| Column                               | Type                       | Notes                                                                                     |
| ------------------------------------ | -------------------------- | ----------------------------------------------------------------------------------------- |
| `owner_id`                           | uuid → users               |                                                                                           |
| `name`, `color`                      | text                       |                                                                                           |
| `source_type`                        | text                       | `phone` (a device records it) \| `import` \| `watch` (workout files)                      |
| `origin_key`                         | text NULL                  | The import source it was created from. Metadata: lookups use `track_origins`              |
| `processing`                         | jsonb                      | `{ preset, stages: [{ id, enabled, params }] }` ([09](09-processing.md#per-track-config)) |
| `processing_rev`                     | int                        | Goes up on every config save                                                              |
| `active_version_id`                  | uuid NULL → track_versions | The version everyone sees                                                                 |
| `point_count`, `first_ts`, `last_ts` | bigint, timestamptz NULL   | Cached; refreshed by ingest and imports                                                   |

### `track_access`

Who a track is shared with; always read-only. PK `(track_id, user_id)`, plus `fields` text[] NULL: what this share shows besides position, time, speed, altitude and heading (`SHARE_OPTIONS` keys). NULL follows the owner's `share_fields`. The owner has no row.

### `track_origins`

Which track an import source belongs to, so importing a newer export finds the same one. PK `(owner_id, origin_key)`, plus `track_id`. Keys look like `google:deviceTag:123` or `owntracks:alice/pixel`. Several can share a track ([08](08-importers.md#sources-that-hand-off)).

### `devices`

A device owns exactly one track, made with it and sharing its name. Tracks without a device came from an import. Nothing else makes a track.

| Column                        | Type                    | Notes                                                                                                      |
| ----------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `user_id`                     | uuid → users            |                                                                                                            |
| `name`                        | text                    | Same as its track's                                                                                        |
| `platform`                    | text NULL               | `android`, set at pairing                                                                                  |
| `track_id`                    | uuid → tracks, UNIQUE   | Its own track                                                                                              |
| `token_hash`                  | text NULL, UNIQUE       | sha256 of the device token. NULL until paired, and after a revoke                                          |
| `config`, `config_rev`        | jsonb, int              | Its settings (`DeviceConfig`, [07](07-mobile-app.md#remote-config)); the rev tells the phone to fetch them |
| `last_seen_at`, `last_status` | timestamptz, jsonb NULL | When it last called the server; its latest heartbeat (`DeviceStatus`)                                      |
| `paired_at`, `revoked_at`     | timestamptz NULL        | `revoked_at` is cleared by re-pairing                                                                      |

Its state isn't stored: `revoked` if `revoked_at` is set, else `active` if there's a `token_hash`, else `pending`.

## Raw data

Never changed by processing, and deleted only when you ask ([above](#what-deleting-does)). A fix goes in `points`, the phone's state in `device_readings`, anything about the person in `health_records` ([ADR 0022](adr/0022-fixes-readings-and-health.md)). Every key, with its label, unit and whether a share may show it, is in [`METRICS`](../packages/shared/src/metrics.ts).

### `points`

PK `(track_id, ts)`: a second point at the same time on a track is a duplicate, and the first one stays. That's what makes sending a batch again safe.

| Column                            | Type                | Notes                                                                                   |
| --------------------------------- | ------------------- | --------------------------------------------------------------------------------------- |
| `track_id`, `ts`                  | uuid, timestamptz   |                                                                                         |
| `geom`                            | Point               |                                                                                         |
| `accuracy`, `vertical_accuracy`   | real NULL           | Metres                                                                                  |
| `altitude`                        | real NULL           | Metres                                                                                  |
| `speed`, `bearing`                | real NULL           | m/s; degrees clockwise from north                                                       |
| `source`                          | text NULL           | `gps` \| `fused` \| `network` \| `wifi` \| `cell` \| `passive` \| `manual` \| `unknown` |
| `activity`, `activity_confidence` | text, smallint NULL | As the source named it (`STILL`, `WALKING`, `IN_VEHICLE`, …); 0–100                     |
| `import_id`                       | uuid NULL → imports | NULL: sent live                                                                         |
| `received_at`                     | timestamptz         |                                                                                         |
| `extra`                           | jsonb NULL          | Whatever else the source gave                                                           |

### `device_readings`

PK `(track_id, ts)`. A reading taken with a fix has the fix's time; one taken while the phone was still stands alone.

| Column      | Type                | Notes                                                                                                                    |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `data`      | jsonb               | `batt` %, `chg` true/false, `net` `wifi` \| `cell` \| `none`, `pressure` hPa, `temp` °C, `dist` m (a workout's distance) |
| `import_id` | uuid NULL → imports | NULL: sent live                                                                                                          |

A second write for the same moment adds the keys that are missing and never changes one that's there. New keys need no migration.

### `health_records`

One row per record, as its source has it. Only its owner can ever read it. UNIQUE `(user_id, metric, source, external_id)`.

| Column                   | Type                 | Notes                                                                               |
| ------------------------ | -------------------- | ----------------------------------------------------------------------------------- |
| `user_id`                | uuid → users         | The person                                                                          |
| `device_id`, `import_id` | uuid NULL            | The phone or import that brought it                                                 |
| `metric`                 | text                 | `steps` \| `hr` (bpm) \| `cad` (rpm) \| `power` (W)                                 |
| `source`, `origin`       | text (`origin` NULL) | `health-connect` \| `import`; the app or device that measured it                    |
| `external_id`            | text                 | The source's ID for it. A workout's is its `activities.external_id`                 |
| `start_ts`, `end_ts`     | timestamptz          |                                                                                     |
| `value`                  | real NULL            | One number for the whole span (steps), **or**                                       |
| `offsets_ms`, `values`   | int[], real[] NULL   | a series (heart rate): `values[i]` was measured `offsets_ms[i]` ms after `start_ts` |
| `modified_at`            | timestamptz NULL     | The source's last edit. Only a newer one replaces the record                        |

### `activities`

A workout from a GPX, FIT, TCX or Strava file. Its points are in `points`, its heart rate and such in `health_records`.

| Column                                                     | Type        | Notes                                                                                                                           |
| ---------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `track_id`, `import_id`                                    | uuid        |                                                                                                                                 |
| `external_id`                                              | text NULL   | `strava:<id>`, `fit:<serial>:<start>`, `tcx:<Id>`, else `<sport>:<start ms>`. UNIQUE per track, so importing again adds nothing |
| `name`, `source_file`                                      | text NULL   |                                                                                                                                 |
| `sport`                                                    | text        | `run`, `ride`, `walk`, `hike`, `swim`, `ski`, `water`, `drive`, `fly`, `other`                                                  |
| `start_ts`, `end_ts`                                       | timestamptz |                                                                                                                                 |
| `distance_m`, `duration_s`, `moving_s`, `elevation_gain_m` | real NULL   |                                                                                                                                 |
| `stats`                                                    | jsonb NULL  | Averages, maximums, calories, laps                                                                                              |

## Processing

How it works is in [09 Processing](09-processing.md). All of this except `track_overrides` and imported `segments` can be rebuilt.

### `track_overrides`

A time range you told processing to `exclude` or `include`: `track_id`, `from_ts`, `to_ts`, `action`, `note`, `created_by`. Deleting it restores what was there before.

### `track_versions`

| Column                   | Type             | Notes                                                                               |
| ------------------------ | ---------------- | ----------------------------------------------------------------------------------- |
| `track_id`               | uuid → tracks    |                                                                                     |
| `config`                 | jsonb            | The whole config it was made with                                                   |
| `processing_rev`         | int              | The track's rev at the time                                                         |
| `pipeline_version`       | text             | Of the algorithm. A newer one re-processes every track when the worker starts       |
| `status`                 | text             | `building`, `ready` (the active one), `superseded` (kept to go back to) or `failed` |
| `range_from`, `range_to` | timestamptz NULL | The data it covers                                                                  |
| `stats`                  | jsonb NULL       | Counts per flag and so on                                                           |

A full run makes a new version. New points only extend the active one. The active version and the last `KEEP_VERSIONS` (2) others are kept.

### `processed_points`

PK `(version_id, ts)`: `geom`, `accuracy`, `speed`, `bearing`, `state` (`moving` \| `stationary`) and `segment_id`. Altitude and the rest are read from the raw point at the same time.

### `point_flags`

PK `(version_id, ts, stage)`: the `flag` a stage gave the raw point at `ts`, with `detail` jsonb ([list](09-processing.md#flags)).

### `segments`

Visits (`stay`) and trips (`move`), from an import or found by processing.

| Column                    | Type               | Notes                                                                                                                          |
| ------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `track_id`                | uuid → tracks      |                                                                                                                                |
| `source`                  | text               | `import` or `pipeline`                                                                                                         |
| `version_id`, `import_id` | uuid NULL          | The version that found it, or the import that brought it                                                                       |
| `kind`                    | text               | `stay` \| `move`                                                                                                               |
| `start_ts`, `end_ts`      | timestamptz        |                                                                                                                                |
| `geom`                    | geometry NULL      | A stay's centre, or an imported trip's line. Processing leaves its trips' empty: their line is the points                      |
| `mode`, `mode_confidence` | text, real NULL    | `walk`, `run`, `cycle`, `vehicle`, `train`, `bus`, `ferry`, `flight`, `unknown`. Imported ones keep Google's name, lower-cased |
| `distance_m`              | real NULL          |                                                                                                                                |
| `place_id`                | uuid NULL → places | The place visited                                                                                                              |
| `stats`                   | jsonb NULL         | The source's own record, or processing's figures                                                                               |

Imported ones are UNIQUE by `(track_id, kind, start_ts)`, so importing again adds nothing.

### `track_days`

One row per local day (the owner's timezone), so years can be drawn without reading every point ([ADR 0009](adr/0009-day-summaries-lod.md)). PK `(track_id, version_id, day)`.

| Column               | Type                  | Notes                                                                                                                                               |
| -------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start_ts`, `end_ts` | timestamptz           | The day's first and last point                                                                                                                      |
| `point_count`        | int                   |                                                                                                                                                     |
| `distance_m`         | real                  |                                                                                                                                                     |
| `bbox`               | Polygon NULL          | For finding days in view                                                                                                                            |
| `line`               | MultiLineStringM NULL | The day's processed line at full detail (only points within about 1 m of a straight stretch dropped). **M is epoch ms**. Split where there are gaps |

## User content

`folders`, `collections`, `places` and `notes` sync with phones ([ADR 0012](adr/0012-offline-sync-lww.md)), so all four also have:

- `id`: made by whoever created the row, which may be a phone that was offline.
- `updated_at`: when the user made the edit. The newest wins.
- `deleted_at`: set when deleted.
- `seq`: taken from `sync_seq` again on every write. Phones ask for everything after the last one they saw.
- `owner_id`, and `import_id` if an import made it.

**`folders`**: `name`, `color`. One level only.

**`collections`**

| Column                   | Type                | Notes                                                                        |
| ------------------------ | ------------------- | ---------------------------------------------------------------------------- |
| `name`, `description`    | text                |                                                                              |
| `folder_id`              | uuid NULL → folders |                                                                              |
| `color`, `icon`, `style` | text, text, jsonb   | How its contents look unless they have their own style. `icon` NULL is a dot |
| `system`                 | text NULL           | `my-places`: the one everybody has, which can't be deleted                   |

**`places`**

| Column           | Type             | Notes                                                                                           |
| ---------------- | ---------------- | ----------------------------------------------------------------------------------------------- |
| `name`, `notes`  | text             |                                                                                                 |
| `geom`           | geometry         | A point or a polygon                                                                            |
| `radius_m`       | real NULL        | How near a visit must be to match it (75 by default)                                            |
| `source`         | text             | `manual`, or where it came from: `google-saved`, `google-visit`, `kml`, `owntracks-waypoint`, … |
| `source_ts`      | timestamptz NULL | When the source says it was saved, not when it was imported                                     |
| `external_ids`   | jsonb NULL       | IDs elsewhere, such as `googlePlaceId`                                                          |
| `details`        | jsonb NULL       | The source's whole record                                                                       |
| `collection_ids` | uuid[]           | The collections it's in                                                                         |
| `style`          | jsonb NULL       | Its own style                                                                                   |

**`notes`**: `ts` (when it's about), `geom` (a point), `title`, `body`, `collection_ids`, `style`.

Membership is an array on the place or note, not a join table, which keeps sync to one row per item. A **style** is `{ color?, icon?, size?, opacity?, width? }`; what an item leaves unset follows its collection.

### `collection_features`

A collection's lines and areas. Each belongs to one collection, and they aren't synced to phones: `owner_id`, `collection_id` → collections, `geom`, `properties` jsonb (everything the source said), `style`, `import_id`.

## `imports`

| Column                       | Type        | Notes                                                                                |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| `owner_id`                   | uuid        |                                                                                      |
| `files`                      | jsonb       | `[{ name, size, path, sha256 }]`. The hash warns you when a file was imported before |
| `status`                     | text        | See the [lifecycle](08-importers.md#lifecycle)                                       |
| `analysis`                   | jsonb NULL  | What was found in the files                                                          |
| `options`                    | jsonb NULL  | What you chose to do with it (`RunImportRequest`)                                    |
| `progress`, `stats`, `error` | NULL        | How it's going; what it wrote, and to which tracks (`ImportStats`); why it failed    |
| `started_at`, `finished_at`  | timestamptz |                                                                                      |

The row stays after the files are gone.

## Redis keyspace

Everything here can be lost without losing data ([ADR 0002](adr/0002-postgis-store-redis-ephemeral-mqtt-transport.md)). Keys are defined in [`redis.ts`](../apps/server/src/redis.ts).

| Key                              | Holds                                                                                                | Expires                          |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------- |
| `sess:{sha256(token)}`           | A web session: `{ userId, createdAt }`                                                               | 30 days after its last use       |
| `usess:{userId}`                 | The user's sessions, to end them all at once                                                         | 30 days after the last sign-in   |
| `pair:{code}`                    | The device a pairing code is for                                                                     | 10 min, or when used             |
| `authfail:{who}`                 | Sign-in attempts since the last good one; `who` is a username, or username + address for a known one | 15 min                           |
| `authturn:{who}`                 | Held while a slowed-down sign-in waits, so they go one at a time                                     | Up to 10 s                       |
| `authknown:{username}:{address}` | This address has signed in to this account                                                           | 90 days                          |
| `live:{trackId}`                 | The live position (`ts`, `pos`) and the live filter's state                                          | Never                            |
| `summary:dirty`                  | Tracks with new points: track → earliest new time                                                    | Emptied by the worker every 30 s |
| `proc:lock:{trackId}`            | Held while a track is being processed                                                                | 2 min, renewed while it runs     |
| `proc:full:{trackId}`            | Counts requests for a full run, so one made during a run isn't lost                                  | Never                            |
| `job:cancel:{importId}`          | Tells a running import to stop                                                                       | 24 h                             |
| `bq:import:*`                    | Import jobs: `analyse`, `run`, `undo`                                                                | When done                        |
| `bq:process:*`                   | Full processing runs, one per track                                                                  | When done                        |

The pub/sub channel `live` carries [live events](06-api.md#live-sse) between API processes.

## Disk (`DATA_DIR`)

```
uploads/<importId>/files/   uploaded files, folders kept
uploads/<importId>/x/       what was in their zips
inbox/                      large exports an admin copied to the server
```

An import's `uploads/` folder is deleted when it finishes, fails, is undone or is deleted. A cancelled import keeps it, to be tried again. Nothing in `inbox/` is ever changed or deleted.

## On the phone

Two SQLite databases:

- **`outside_tracker.db`**: fixes and readings waiting to be sent. Unsent ones are never deleted, and rejected ones move to `dead_letter` ([07](07-mobile-app.md#fixstore-sqlite)).
- **`outside.db`**: a copy of your synced content, and an `outbox` of edits to push ([07](07-mobile-app.md#js-app-data-expo-sqlite)).

Health data isn't copied: it stays in Health Connect until it's sent.

## Planned tables

Not in the schema yet. Each comes with its step, as a generated migration.

- **`cell_months`** (step 7, heatmap and fog of war): `track_id`, `version_id`, `month` date (first day of the month), `res` smallint (7 or 9), `cell` bigint (H3 index), `center` geometry(Point, 4326), `hits` int, `first_ts`, `last_ts`. PK `(track_id, version_id, month, res, cell)`. GiST `(center)`.
- **`integrations`** (step 6, Home Assistant): `id`, `owner_id`, `kind` (`home-assistant` \| `mqtt`), `config` jsonb (secrets encrypted with AES-256-GCM using `APP_SECRET`), `enabled`, `status` jsonb.
- **`integration_mappings`** (step 6): `integration_id`, `external_key` (e.g. `device_tracker.car`), `track_id`, `enabled`. Step 6 also brings back `tracks.ha_publish` and the `ha` track type (removed in `0003_true_up` because nothing used them).
- **Place detection** (step 3.2) needs no table: a circle is a place with a centre and `radius_m`, kept in a built-in collection (`collections.system = 'place-detection'`, one per user like My places). Matching then looks only at those places, and ordinary places lose their radius.

## Migration workflow

1. Edit `apps/server/src/db/schema/*.ts`.
2. `yarn workspace @outside/server db:generate` writes `migrations/NNNN_<name>.sql`. Review the SQL and commit it.
3. If existing data has to move, add that SQL to the generated file (as `0002_track_data` and `0003_true_up` do), before any constraint it has to satisfy. Stop `yarn dev` first: it applies a migration as soon as the file is saved, and never runs it again after an edit. What drizzle-kit can't express at all, so far only the extensions, gets a `drizzle-kit generate --custom` migration ([ADR 0021](adr/0021-fresh-start.md)).
4. The server runs pending migrations on start, before listening.

Geometry types other than `Point` are `customType`s in `db/geo.ts`. `extensionsFilters: ["postgis"]` in `drizzle.config.ts` keeps PostGIS's own tables out of it.
