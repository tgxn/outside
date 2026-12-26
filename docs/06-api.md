# 06: API

## Conventions

- **Base path:** `/api/v1`. JSON in and out, `camelCase` properties.
- **Auth:**
  - Web: session cookie, plus `X-Outside-Client: web` on writes.
  - Mobile: `Authorization: Bearer od_…` (device token).
  - Scripts: `Authorization: Bearer <session token>`.

  See [05 Auth & permissions](05-auth-and-permissions.md).

- **Times** are integer **epoch ms UTC** (`ts`, `from`, `to`). **IDs** are UUIDv7 strings.
- **Errors:** `{ "error": { "code": "not_found", "message": "Track not found", "details": {} } }`.

| HTTP | `code`              | When                                                                      |
| ---- | ------------------- | ------------------------------------------------------------------------- |
| 400  | `validation_failed` | Bad edge payload (ingest, sync, upload) or bad query params               |
| 401  | `unauthorized`      | No or invalid session or token, revoked device                            |
| 403  | `forbidden`         | Authenticated but not allowed (no `can_upload`, no access, disabled user) |
| 404  | `not_found`         |                                                                           |
| 409  | `conflict`          | Setup already done, duplicate username, import not in a runnable state    |
| 413  | `payload_too_large` | Ingest batch > 1000 points or body > 5 MB                                 |
| 429  | `rate_limited`      | Too many login, setup or pairing attempts from one client in a minute     |
| 500  | `internal`          | Logged with a request ID, returned in `X-Request-Id`                      |

- **Validation:** only edge endpoints (ingest, sync, uploads, and integration config once built) use zod. Other bodies are typed in `@outside/shared` and checked by DB constraints ([ADR 0013](adr/0013-validation-at-edges.md)).
- **Lists** return `{ items }`. The long ones (places, notes, lines and areas) page with `?offset=&limit=` and add `total`. Cursor paging is planned for when a list needs it.
- **Planned** marks endpoints designed but not built yet, with the step that brings them ([15](15-build-order.md)).

## Endpoint catalogue

### Auth & users

| Method & path                                                           | Auth                             | Purpose                                                                                                                            |
| ----------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/setup`                                                       | none                             | `{ needed }`                                                                                                                       |
| `POST /auth/setup`                                                      | none (only while no users exist) | Create the first admin                                                                                                             |
| `POST /auth/login` / `POST /auth/logout`                                | none / session                   | Web session                                                                                                                        |
| `GET /auth/me`                                                          | any                              | Current user (+ device, if a device token) and `shareFields`, what your shares show by default                                     |
| `PATCH /auth/me { shareFields }`                                        | session                          | Change that default ([ADR 0023](adr/0023-read-only-shares.md))                                                                     |
| `POST /auth/password`                                                   | session                          | Change own password                                                                                                                |
| `POST /auth/device-login`                                               | none                             | Log in from the app: create a device (+ its track), or re-pair one with `deviceId` ([pairing](05-auth-and-permissions.md#pairing)) |
| `GET/POST /users`, `PATCH /users/:id`, `POST /users/:id/reset-password` | admin                            | User management (`role`, `canUpload`, `disabled`)                                                                                  |
| `GET /users/directory`                                                  | session                          | Other active users (`id`, `username`, `displayName`), for choosing who to share a track with                                       |

### Devices

A device owns exactly one track, created with it ([05](05-auth-and-permissions.md#devices-and-their-tracks)). States: `pending` → `active` → `revoked`.

| Method & path                                       | Auth                   | Purpose                                                                                                                               |
| --------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /devices`                                      | session                | Own devices (admins: `?userId=`)                                                                                                      |
| `POST /devices { name, userId? }`                   | session (`can_upload`) | Create a device **and its track** (same name). Returns `{ device, track, pairing: { code, qrUri, expiresAt } }`. `userId`: admin only |
| `POST /devices/:id/pairing-code`                    | session                | Fresh one-time code to pair or **re-pair** this device (new phone, reinstall, after revoke)                                           |
| `POST /devices/pair { code, platform, appVersion }` | none (code)            | Redeem a code: issues a new token (any previous one stops working). Returns `{ deviceId, token, trackId, config, configRev }`         |
| `PATCH /devices/:id`                                | session                | `name` (renames the track too), `config` (bumps `configRev`)                                                                          |
| `POST /devices/:id/revoke`                          | session                | Withdraw the token; the device and track stay (state `revoked`)                                                                       |
| `DELETE /devices/:id`                               | session                | Delete the device. **Its track and data are kept**                                                                                    |
| `GET /device/config`                                | device                 | `{ trackId, config, configRev, serverTime }`                                                                                          |
| `PATCH /device/config { config }`                   | device                 | The phone saves its own Settings changes (mode, upload policy); merged into the stored config, bumps `configRev`                      |
| `POST /device/heartbeat`                            | device                 | `{ battery, queue: { unsent, deadLetter, oldestUnsentTs }, permissions, mode, appVersion }` → updates `last_status`                   |

### Tracks

| Method & path                                                                 | Purpose                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /tracks`                                                                 | Own tracks plus tracks shared with you, with cached stats, active version ID, `processing` (`{ preset, custom }`) and `deviceId` (owning device, or null for import/manual tracks)                                  |
| `POST /tracks`                                                                | Manual track (default `sourceType: manual`). Device tracks come from `POST /devices`, import tracks from imports                                                                                                    |
| `PATCH /tracks/:id` / `DELETE /tracks/:id`                                    | Edit (renaming a device's track renames the device). Delete requires `?confirm=<track name>` and also deletes the track's device                                                                                    |
| `GET /tracks/:id` / `GET /tracks/:id/access`                                  | One track (with your access, `owner` or `read`) / its shares, `{ items: [{ userId, username, fields }] }` (owner only)                                                                                              |
| `GET /tracks/:id/contents`                                                    | What a track holds: raw and processed points, visits and trips (imported and found), places visited, workouts, days per year, the imports that wrote to it and points from live uploads                             |
| `PUT /tracks/:id/access` / `DELETE /tracks/:id/access/:userId`                | Owner only. Share with a user or change what their share shows (`{ userId, fields }`: `SHARE_OPTIONS` keys, or null to follow your default) / stop sharing ([ADR 0023](adr/0023-read-only-shares.md))               |
| `GET /tracks/:id/processing` / `PUT /tracks/:id/processing`                   | Owner only, like versions and overrides. Get or save the config. Saving bumps `processing_rev` and queues a full re-run                                                                                             |
| `POST /tracks/:id/process`                                                    | Queue a full re-run now (`{ from?, to? }`)                                                                                                                                                                          |
| `GET /tracks/:id/versions` / `POST /tracks/:id/versions/:vid/activate`        | List versions / roll back to a kept version                                                                                                                                                                         |
| `GET/POST/DELETE /tracks/:id/overrides` (`DELETE /tracks/:id/overrides/:oid`) | Manual exclude or include ranges (queues an incremental re-run from the range's start)                                                                                                                              |
| `DELETE /tracks/:id/points?from&to&confirm=1`                                 | **Planned (step 4 leftovers).** Explicit raw delete for a range on one track (re-processes afterwards)                                                                                                              |
| `GET /tracks/:id/export`                                                      | Owner only. The whole track as one JSON file (`TrackExportFile`) to import on another server: track settings, overrides, workouts, imported visits and trips with their places, raw points ([below](#track-export)) |

#### Track export

`GET /tracks/:id/export` answers with `Content-Disposition: attachment; filename="outside-track-<name>-<YYYY-MM-DD>.json"`, gzipped on the wire when the client accepts it. The body is a `TrackExportFile` ([ADR 0020](adr/0020-track-export-format.md)), written from one read-only snapshot, members in this order:

```jsonc
{
  "format": "outside-track",
  "version": 1,
  "exportedAt": 1765065600000,
  "generator": "outside 0.3.0",
  "track": { "id": "…", "name": "Pixel", "sourceType": "phone", "color": "#2f9e44", "icon": null, "originKey": null,
             "origins": ["google:deviceTag:9"], "processing": { "preset": "phone-good", "stages": [] },
             "haPublish": false, "pointCount": 12, "firstTs": 0, "lastTs": 0, "createdAt": 0 },
  "overrides": [{ "fromTs": 0, "toTs": 0, "action": "exclude", "note": "tunnel" }],
  "activities": [{ "externalId": "strava:42", "sport": "walk", "startTs": 0, "endTs": 0, … }],
  "segments": [{ "source": "import", "kind": "stay", "startTs": 0, "endTs": 0, "geom": { "type": "Point", … }, "place": { … } }],
  "health": [{ "metric": "hr", "externalId": "strava:42", "startTs": 0, "endTs": 60000, "offsetsMs": [0, 60000], "values": [98, 104], … }],
  "readings": [{ "ts": 0, "data": { "batt": 77, "pressure": 1013.5 } }],
  "points": [{ "ts": 0, "lat": -33.86, "lon": 151.2, "acc": 5, "src": "gps", "extra": { … } }]
}
```

`health` holds only the owner's records that this track's workouts brought. Points use the `IngestPoint` shape, without absent fields; files from before 2026-12-26 also have `batt`, `chg`, `net` and `metrics` on them, which still import. Processed output isn't included: the importing server re-processes the track. A failure part-way aborts the download rather than ending the file early. The `outside-track` importer reads it back ([08](08-importers.md#outside-track-exports-outside-track)). GPX, GeoJSON and CSV exports for other tools aren't built yet.

### Time-range queries

On a track shared with you, what its share doesn't show is null, or missing from `readings` ([ADR 0023](adr/0023-read-only-shares.md)).

These read the **active version** of each track. A range is `from` / `to` in epoch ms; days are the viewer's timezone's. (Planned with step 5: `months=2024-11,2024-12,2025-01`, non-contiguous allowed, and `year=2019`, resolved in the user's timezone.)

| Method & path                                                            | Returns                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /days?tracks=a,b&from&to&limit&order=asc\|desc&byTrack=1`           | `{ items: [{ day, count, distanceM?, byTrack? }] }` (`DayCount`): days with data, from the day summaries of tracks that have a processed version and from raw points for those that don't. `byTrack=1` adds points per track (the timeline's stacked histogram); `limit=1&order=desc` finds the nearest day with data                                                                                                     |
| `GET /lines?tracks=a,b&from&to&lod=auto\|hi\|mid\|lo&bbox=w,s,e,n&alt=1` | `{ lod, tracks: { [trackId]: { days: [{ day, parts: [[[lon, lat, t], …], …] }] } } }`. `t` = epoch ms; `alt=1` adds the raw point's altitude as a 4th value (elevation colouring); `bbox` keeps only days whose line passes through it                                                                                                                                                                                    |
| `GET /points?track=a&from&to&raw=0\|1&version=`                          | Full-resolution points for short spans (capped at 7 days): the active processed version by default (`{ trackId, raw: false, versionId, points }`, each with its `state`), raw with `raw=1` (or while the track has no processed version). `raw=1&detail=1` adds every raw field and the version's `flags` (the processing editor). Processed points take altitude, source and battery from the raw point at the same time |
| `GET /points/detail?track=a&ts=`                                         | Everything about the raw point nearest `ts` (within an hour): every raw field, the processed position and how far cleaning moved it, flags, the gaps to the previous and next fix, the visit or trip it falls in, the import it came from, the nearest phone `readings` (within 30 min) and, on your own tracks only, your nearest heart rate, cadence and power as `health` (within 5 min) (the map's point popup)       |
| `GET /readings?track=a&from&to`                                          | Phone and watch readings in time order (≤ 7 days): `{ trackId, readings: [{ ts, data }] }`, including those taken without a fix                                                                                                                                                                                                                                                                                           |
| `GET /segments?track=a&from&to&source=imported\|pipeline\|all`           | Stays and trips (≤ 31 days): imported ones by default, the active processed version's with `source=pipeline`, both with `all` (`SegmentOut`)                                                                                                                                                                                                                                                                              |
| `GET /activities?tracks&…range&sport=` / `GET /activities/:id`           | **Planned (step 5).** Activity list / one activity with its heart rate, cadence and power series                                                                                                                                                                                                                                                                                                                          |
| `GET /cells?tracks=a,b&…range&res=7\|9&bbox=…`                           | **Planned (step 7).** `{ cells: [{ cell, hits, firstTs, lastTs }] }`, summed over `cell_months`. Partial months at the edges are computed from `track_days`                                                                                                                                                                                                                                                               |

`lod=auto` resolves by span. Coordinates are rounded to 6 decimals (~0.1 m) at `hi` and 5 (~1 m) at `mid` and `lo`.

| Span       | LOD   |
| ---------- | ----- |
| ≤ 7 days   | `hi`  |
| ≤ 120 days | `mid` |
| longer     | `lo`  |

Planned with step 5: a tight viewport `bbox` raising the LOD one level, and responses cached in Redis keyed by the version IDs used. Details in [10 Timeline & playback](10-timeline-and-playback.md).

### Health data

Your own `health_records`; no track, share or admin role gives access to anyone else's ([ADR 0022](adr/0022-fixes-readings-and-health.md)). It's `/health-data` because `/health` is the uptime check.

| Method & path                                        | Returns                                                                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /health-data?metrics=hr,steps&from&to`          | Records overlapping the range (≤ 31 days), whole (`HealthRecord`). All metrics by default                   |
| `GET /health-data/summary`                           | Per metric, source and origin: records, values, first and last time (the web's **Health data** page)        |
| `DELETE /health-data?metric&source&origin&confirm=1` | Session only. Deletes one row of the summary → `{ deleted }`. Without `origin`, only records that name none |

### Ingest

`POST /ingest/points`, authenticated with a device token.

```ts
// @outside/shared
interface IngestBatch {
  // No trackId: the device token identifies the device, and the device owns exactly one track.
  points: IngestPoint[]; // 1..1000, any order
}
interface IngestPoint {
  ts: number; // epoch ms (fix time, not send time)
  lat: number;
  lon: number;
  acc?: number; // m
  alt?: number;
  vacc?: number;
  spd?: number; // m/s
  brg?: number; // degrees
  src?: "gps" | "fused" | "network" | "wifi" | "cell" | "passive" | "manual" | "unknown";
  batt?: number;
  chg?: boolean;
  net?: "wifi" | "cell" | "none";
  act?: string;
  actConf?: number;
  metrics?: Record<string, number>;
  extra?: Record<string, unknown>;
}
interface IngestResult {
  accepted: number;
  duplicates: number; // already stored (same track + ts)
  rejected: { index: number; reason: string }[];
  configRev: number; // phone pulls /device/config if changed
}
```

`batt`, `chg`, `net` and `metrics` are stored as a reading at the fix's time (`device_readings`), not on the point.

**Server behaviour**

1. Check the whole batch's shape with zod, then check each point on its own. Malformed points go into `rejected[]`; the batch isn't failed because of one bad point. Reject reasons: `lat_range`, `lon_range`, `ts_future` (> now + 24 h), `ts_ancient` (< 2000-01-01), `not_finite`, and `invalid` (wrong types or out-of-range optional fields).
2. Insert the valid points in one statement: `INSERT … ON CONFLICT (track_id, ts) DO NOTHING RETURNING ts`. Accepted points are those returned; duplicates are the remainder.
3. Update the track's cached stats and `devices.last_seen_at`.
4. Run the live filter on accepted points newer than the current live point ([09 Processing](09-processing.md#live-filter)). Update `live:{trackId}` and publish SSE when the live position moves on (HA push arrives in step 6).
5. Mark the track for incremental processing: the earliest accepted `ts` goes into the `summary:dirty` hash, which the worker drains every 30 s.
6. Respond `200` once the insert has committed.

**Why re-sends are safe:** if the phone never receives the response, it resends the same batch. Every point comes back as a duplicate and the phone marks them sent. No data is lost and nothing is double-counted.

**Readings and health records** go to two more endpoints, with the same device token, per-item rejects (`rejected: { index, reason }[]`) and `configRev`. Both answer `IngestDataResult`: `{ accepted, updated, duplicates, rejected, configRev }`.

| Endpoint                | Body (1..1000 items)                                                                                        | Repeats                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /ingest/readings` | `{ readings: { ts, data: { batt?, chg?, net?, pressure?, temp?, … } }[] }`; other keys are kept as they are | By `(track, ts)`: adds missing keys (`updated`), never changes one                      |
| `POST /ingest/health`   | `{ records: { metric, externalId, origin?, startTs, endTs, modifiedAt?, value? \| offsetsMs + values }[] }` | By `externalId`: a newer `modifiedAt` replaces the record (`updated`), else a duplicate |

### Sync

Offline-first sync for user content: `place`, `note`, `collection`, `folder` ([ADR 0012](adr/0012-offline-sync-lww.md)).

**Push:** `POST /sync`

```ts
interface SyncPush {
  changes: {
    entity: "place" | "note" | "collection" | "folder";
    id: string; // client UUIDv7
    op: "upsert" | "delete";
    updatedAt: number; // client edit time (ms)
    data?: Record<string, unknown>; // full row for upsert (geometry as GeoJSON)
  }[];
}
interface SyncPushResult {
  results: { id: string; status: "applied" | "stale" | "rejected"; reason?: string; server?: unknown }[];
}
```

An incoming change is applied when its `updatedAt` is newer than the stored `updated_at`, or the row doesn't exist yet. A delete sets `deleted_at`. Otherwise the result is `stale`, and the current server row comes back in `server`. Every applied write sets `seq = nextval('sync_seq')`.

An update leaves alone the fields its payload leaves out (`externalIds`, `collectionIds`, a note's `placeId`), so a client that only edits a place's name and notes can't take it out of its collections. A place's `source` is set when it's created and never changed by sync.

**Pull:** `GET /sync?since=<seq>&limit=1000` → `{ changes: [{ entity, id, seq, updatedAt, deletedAt, data }], cursor, hasMore }`. Covers rows owned by the user. The client stores `cursor`.

The web app uses ordinary CRUD (`/places`, `/notes`, `/collections`, `/folders`) that sets `updated_at = now()` and a new `seq` on every write, so phones pull web edits and the last write wins either way. A **new** place or note pushed with no collections goes into My places.

### Collections, places, notes, lines & areas (step 3f)

Collections hold places and notes (shared between collections) and their own lines and areas; folders hold collections ([ADR 0018](adr/0018-tracks-and-collections.md)). Types: `Collection`, `Folder`, `PlaceRow`, `NoteRow`, `FeatureRow`, `ItemStyle` in `@outside/shared`.

| Method & path                                                                                     | Purpose                                                                                                                                         |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /collections`                                                                                | `{ folders, collections, placeSources }`: every collection with its counts of places, notes, lines and areas                                    |
| `GET /collections/:id/geojson`                                                                    | One collection as GeoJSON: places, notes and features (`kind`), with times, and each item's own style as `styleColor`/`styleIcon`/`styleSize`/… |
| `POST /collections` / `PATCH` / `DELETE /collections/:id`, `POST /collections/:id/merge { into }` | Name, folder, description, colour, marker, default `style`; delete keeps the points and deletes the lines and areas; merge moves everything     |
| `POST /folders` / `PATCH` / `DELETE /folders/:id`                                                 | Folders; delete keeps the collections, outside any folder                                                                                       |
| `GET /places?place=` / `?note=`                                                                   | One place or note as GeoJSON (the map's "show on map")                                                                                          |
| `GET /places/list?q&collection&folder&source&offset&limit`                                        | Places: search and filters, paged (`collection=none`: in no collection; visited only via `source`)                                              |
| `GET /places/:id`                                                                                 | One place with its source record (`details`), external ids, style and dates                                                                     |
| `POST /places` / `PATCH` / `DELETE /places/:id`                                                   | Create (source `manual`; no `collectionIds` → My places), edit (name, notes, position, `style`), delete (soft)                                  |
| `POST /places/collections { placeIds, add?, remove?, keepInOne? }`                                | Add places to, or remove them from, collections in bulk; with `keepInOne`, nothing leaves its only collection (`{ updated, kept }`)             |
| `GET /notes/list?q&collection&folder&offset&limit`, `GET /notes/:id`                              | Notes, newest first                                                                                                                             |
| `POST /notes` / `PATCH` / `DELETE /notes/:id`, `POST /notes/collections`                          | Write (no `collectionIds` → My places), edit (title, body, time, position, `style`), delete (soft), bulk collection membership                  |
| `GET /features/list?collection&offset&limit`, `PATCH` / `DELETE /features/:id`                    | A collection's lines and areas (with length, area and bbox); move (`collectionId`), style, delete                                               |
| `POST /styles { places?, notes?, features?, style }`                                              | Set (or with `null`, clear) the own style of many items at once                                                                                 |
| `GET /places/suggestions?…range`                                                                  | Planned (step 7): frequently visited stays not linked to any place                                                                              |

### Imports

Uploaders only (`can_upload`, or admin). Types are in `@outside/shared` (`ImporterInfo`, `ImportDto`, `RunImportRequest`).

| Method & path                       | Purpose                                                                                                                                                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /importers`                    | Registry: `[{ id, label, produces, howTo: { source, files, notes, verified }, options: [{ key, label, type, values?, default? }] }]`                                                                                                                                                                          |
| `POST /imports`                     | Multipart upload of one or more files or folders (streamed to disk, folder paths kept), **or** `{ inboxPath }` (admin session). Creates the import and queues `analyse`. 201 with the import                                                                                                                  |
| `GET /imports/inbox`                | Admin: top-level entries of `DATA_DIR/inbox` (`[{ path, size, isDir }]`)                                                                                                                                                                                                                                      |
| `GET /imports` / `GET /imports/:id` | List (newest 200) / detail: `status`, `sections` (one per importer, each with its analysis), `unrecognised` files, `run`, `progress`, `stats`, `duplicateOf` (earlier imports with a file of the same hash)                                                                                                   |
| `POST /imports/:id/run`             | Only when `ready`. Body `{ sections: [{ importerId, skip?, mapping: { [sourceKey]: { kind: "new", name, sourceType, color? } \| { kind: "existing", trackId } \| { kind: "skip" } }, defaultTarget?, options }], from?, to? }`. Unmapped sources get a new track (or the existing one with that `origin_key`) |
| `POST /imports/:id/cancel`          | A queued or running job stops within about a second, and a run then removes what it had written before ending `cancelled`. An `uploaded` or `ready` import is cancelled immediately. Files and analysis are kept                                                                                              |
| `POST /imports/:id/retry`           | Only for a `cancelled` import that holds no data: back to `ready` (its `run` keeps the last choices), or to analysing if analysis never finished. 409 if its files are gone                                                                                                                                   |
| `DELETE /imports/:id/data`          | **Undo** (202, runs in the worker): deletes the import's points, segments, activities, lines and areas, soft-deletes its places and collections, deletes tracks it created that are now empty, and sets status `undone`. Only for `done`, `failed` or `cancelled` imports                                     |
| `DELETE /imports/:id`               | Removes the record and any files it kept (204). Only when it holds no data: `undone`, `cancelled`, or `failed` before running; otherwise 409 (undo first)                                                                                                                                                     |

Uploaded files are deleted when an import finishes, fails, is undone or is deleted; a cancelled import keeps them so it can be tried again. Inbox originals are never touched.

See [08 Importers](08-importers.md).

Run requests accept `{ kind: "new", …, group }` targets: sources with the same group id share one track ([08](08-importers.md#sources-that-hand-off)).

### Integrations

**Planned (step 6).** `GET/POST/PATCH/DELETE /integrations`, `GET/PUT /integrations/:id/mappings`, `POST /integrations/:id/test`, and `POST /integrations/:id/backfill { from, to }`. Admin only. See [13 Home Assistant](13-home-assistant.md).

### Live (SSE)

`GET /live?tracks=a,b` returns the current live positions as `{ items: LivePosition[] }`. `GET /live/stream?tracks=a,b` returns `text/event-stream`. A heartbeat comment is sent every 25 s. `position` is the live filter's position; `version` is sent when a track's active version is replaced (`status: "ready"`) or updated by an incremental run (`"updated"`). When what you may see of a shared track changes, the server ends the stream; reconnecting picks up the new access.

| Event      | Data                                                                       |
| ---------- | -------------------------------------------------------------------------- |
| `position` | `{ trackId, ts, lat, lon, acc, spd, brg, batt }`                           |
| `version`  | `{ trackId, versionId, status }`                                           |
| `import`   | `{ importId, ownerId, status, progress }`: sent only to the import's owner |

### Map config

`GET /map-config` (any auth) → `{ vectorTileJson, glyphs, sprite, rasterOsm }`, taken from env. Web and mobile pass it to `buildStyle()` ([12](12-maps-and-themes.md)).

### Health

`GET /health` (no auth) → `{ ok, db, redis, version, uptimeS }`. The phone's uploader also uses it as a reachability probe.
