# 06: API

Every HTTP endpoint the server has, who may call it and what it does. Exact request and response shapes are TypeScript types in [`packages/shared/src/types.ts`](../packages/shared/src/types.ts), named here in `code`; [`client.ts`](../packages/shared/src/client.ts) is a typed client for them. Endpoints that are designed but not built are [at the end](#not-built-yet).

## Conventions

- **Base path:** `/api/v1`. JSON in and out, `camelCase` properties.
- **Values:** times are integer epoch **ms UTC**, IDs are UUIDv7 strings, units are metres, m/s, degrees and %.
- **Lists** return `{ items }`. Places, notes, and lines and areas are paged with `?offset=&limit=` (100 by default, at most 500) and add `total`.
- **Success** is `200`, `201` when something was created, `202` when the worker carries on with it, or `204` with no body.
- **Validation:** ingest, sync and uploaded files are checked strictly (zod). Other bodies get light type checks, with database constraints behind them ([ADR 0013](adr/0013-validation-at-edges.md)).

### Who may call what

Credentials are a session cookie (web), `Authorization: Bearer od_…` (a phone's device token) or `Authorization: Bearer <session token>` (scripts). A write that uses the cookie must also send `X-Outside-Client: web`. Details in [05 Auth & permissions](05-auth-and-permissions.md).

The **Auth** column says what an endpoint accepts:

| Auth       | Means                                                                 |
| ---------- | --------------------------------------------------------------------- |
| `none`     | No sign-in                                                            |
| `any`      | A session or a device token (which acts as its user)                  |
| `session`  | A signed-in user, not a phone                                         |
| `device`   | A phone's device token                                                |
| `uploader` | A session or device token whose user has `can_upload` (admins always) |
| `admin`    | An admin's session                                                    |

You only ever reach your own data, plus tracks shared with you. Anything else is a `404`, for admins too (they manage users and devices, not other people's data). **Owner** in the tables below means a shared track isn't enough (`403`).

```sh
# Sign in, keep the cookie, read, write
curl -c jar -H 'Content-Type: application/json' \
  -d '{"username":"me","password":"…"}' https://outside.example.int/api/v1/auth/login
curl -b jar https://outside.example.int/api/v1/tracks
curl -b jar -H 'X-Outside-Client: web' -H 'Content-Type: application/json' \
  -d '{"name":"Trips"}' https://outside.example.int/api/v1/folders
```

### Errors

`{ "error": { "code": "not_found", "message": "Track not found", "details": {} } }`

| HTTP | `code`              | When                                                                                                               |
| ---- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 400  | `validation_failed` | Bad body or query parameters                                                                                       |
| 401  | `unauthorized`      | No or invalid session or token, revoked device                                                                     |
| 403  | `forbidden`         | Signed in but not allowed, or the user is disabled                                                                 |
| 404  | `not_found`         | It doesn't exist, or you can't see it                                                                              |
| 409  | `conflict`          | Already exists, or not possible in its current state                                                               |
| 413  | `payload_too_large` | JSON body over 5 MB (16 KB on the routes that need no sign-in), too many items in a batch, upload over the limit   |
| 415  | `validation_failed` | Compressed request body                                                                                            |
| 429  | `rate_limited`      | Too many login, setup or pairing attempts from one client in a minute, or too many failed sign-ins for one account |
| 500  | `internal`          | Logged with the request ID that every response carries (`X-Request-Id`)                                            |

## Auth & users

| Endpoint                         | Auth    | What it does                                                          |
| -------------------------------- | ------- | --------------------------------------------------------------------- |
| `GET /auth/setup`                | none    | `{ needed }`: whether the first admin still has to be created         |
| `POST /auth/setup`               | none    | Create the first admin. Only while there are no users                 |
| `POST /auth/login`               | none    | Start a web session (sets the cookie)                                 |
| `POST /auth/logout`              | none    | End the session, if there is one                                      |
| `POST /auth/device-login`        | none    | Sign in from the app: create a device, or re-pair one with `deviceId` |
| `GET /auth/me`                   | any     | You, the device (with a device token), and what your shares show      |
| `PATCH /auth/me`                 | session | `{ shareFields }`: what your shares show by default                   |
| `POST /auth/password`            | session | Change your own password                                              |
| `GET /users/directory`           | session | Other active users, names only, for choosing who to share with        |
| `GET /users`                     | admin   | All users                                                             |
| `POST /users`                    | admin   | Create a user                                                         |
| `PATCH /users/:id`               | admin   | `displayName`, `role`, `canUpload`, `timezone`, `disabled`            |
| `POST /users/:id/reset-password` | admin   | Set a new password and end the user's sessions                        |

Users are disabled, not deleted. Changing a user's timezone re-processes their tracks, because days then start at another hour.

## Devices

A device owns exactly one track, created with it ([05](05-auth-and-permissions.md#devices-and-their-tracks)). Its state is `pending`, then `active` once paired, or `revoked`. An admin can manage anyone's devices.

| Endpoint                         | Auth               | What it does                                                                         |
| -------------------------------- | ------------------ | ------------------------------------------------------------------------------------ |
| `GET /devices`                   | session            | Your devices (admins: `?userId=`)                                                    |
| `POST /devices`                  | session + uploader | Create a device and its track, `{ name }`. Returns both, and a pairing code          |
| `PATCH /devices/:id`             | session            | `name` (renames the track too), `config` (bumps `configRev`)                         |
| `POST /devices/:id/pairing-code` | session            | A new one-time code, to pair or re-pair a phone                                      |
| `POST /devices/:id/revoke`       | session            | Withdraw the token. The device and its track stay                                    |
| `DELETE /devices/:id`            | session            | Delete the device. **Its track and data stay**                                       |
| `POST /devices/pair`             | none (the code)    | Redeem a code: `{ deviceId, token, trackId, config, configRev }`. Ends the old token |

The phone itself uses:

| Endpoint                 | Auth   | What it does                                                                                  |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------- |
| `GET /device/config`     | device | `{ trackId, config, configRev, serverTime }`                                                  |
| `PATCH /device/config`   | device | Save settings changed on the phone: `{ config }`, merged into the stored one                  |
| `POST /device/heartbeat` | device | Report battery, queue, permissions, mode and app version (`DeviceStatus`), kept as the latest |

## Tracks

| Endpoint                            | Auth               | What it does                                                                        |
| ----------------------------------- | ------------------ | ----------------------------------------------------------------------------------- |
| `GET /tracks`                       | any                | Your tracks and those shared with you (`Track`)                                     |
| `POST /tracks`                      | session + uploader | Create a manual track. Devices and imports make their own                           |
| `GET /tracks/:id`                   | any                | One track                                                                           |
| `GET /tracks/:id/contents`          | any                | What it holds: counts of points, visits, trips and workouts, days per year, imports |
| `PATCH /tracks/:id`                 | session, owner     | `name` (renames its device too), `color`, `icon`, `haPublish`                       |
| `DELETE /tracks/:id?confirm=<name>` | session, owner     | Delete the track, all its data **and its device**                                   |
| `GET /tracks/:id/export`            | session, owner     | Download the whole track as one file ([below](#track-export))                       |

**Sharing** ([ADR 0023](adr/0023-read-only-shares.md)). A share is read-only. Whoever it's for always sees position, time, speed, altitude and heading; the rest (`SHARE_OPTIONS`) only if the share shows it, and otherwise gets `null` or nothing at all. Health data is never shared.

| Endpoint                            | Auth           | What it does                                                                        |
| ----------------------------------- | -------------- | ----------------------------------------------------------------------------------- |
| `GET /tracks/:id/access`            | session, owner | Who it's shared with                                                                |
| `PUT /tracks/:id/access`            | session, owner | Share, or change a share: `{ userId, fields }`. `fields: null` follows your default |
| `DELETE /tracks/:id/access/:userId` | session, owner | Stop sharing                                                                        |

**Processing** ([09](09-processing.md)). Raw points are never changed: a run writes a new version, and the active version is what everyone sees.

| Endpoint                                  | Auth           | What it does                                                                  |
| ----------------------------------------- | -------------- | ----------------------------------------------------------------------------- |
| `GET /tracks/:id/processing`              | any, owner     | `{ config, processingRev, activeVersionId }`                                  |
| `PUT /tracks/:id/processing`              | session, owner | Save the config (`{ preset, stages }`) and queue a full run                   |
| `POST /tracks/:id/process`                | session, owner | Queue a full run now (always the whole track)                                 |
| `GET /tracks/:id/versions`                | any, owner     | The versions kept                                                             |
| `POST /tracks/:id/versions/:vid/activate` | session, owner | Switch to a kept version                                                      |
| `GET /tracks/:id/overrides`               | any, owner     | Manual corrections                                                            |
| `POST /tracks/:id/overrides`              | session, owner | `{ fromTs, toTs, action: "exclude" \| "include", note? }`                     |
| `DELETE /tracks/:id/overrides/:oid`       | session, owner | Remove one. Either way the track is re-processed from there within about 30 s |

### Track export

`GET /tracks/:id/export` downloads a `TrackExportFile` (`outside-track-<name>-<YYYY-MM-DD>.json`), which another Outside server imports ([ADR 0020](adr/0020-track-export-format.md), [08](08-importers.md#outside-track-exports-outside-track)). Members come in this order:

```jsonc
{
  "format": "outside-track",
  "version": 1,
  "exportedAt": 1765065600000,
  "generator": "outside 0.3.0",
  "track": { "id": "…", "name": "Pixel", "sourceType": "phone", … }, // its settings and origin keys
  "overrides": [{ "fromTs": 0, "toTs": 0, "action": "exclude", "note": "tunnel" }],
  "activities": [{ "externalId": "strava:42", "sport": "walk", "startTs": 0, "endTs": 0, … }],
  "segments": [{ "source": "import", "kind": "stay", "startTs": 0, "endTs": 0, "geom": { … }, "place": { … } }],
  "health": [{ "metric": "hr", "externalId": "strava:42", "offsetsMs": [0, 60000], "values": [98, 104], … }],
  "readings": [{ "ts": 0, "data": { "batt": 77, "pressure": 1013.5 } }],
  "points": [{ "ts": 0, "lat": -33.86, "lon": 151.2, "acc": 5, "src": "gps" }] // IngestPoint
}
```

- `segments` are the imported visits and trips. Processed output isn't included: the importing server makes its own.
- `health` is only what this track's workouts brought.
- Files from before 2026-12-26 have `batt`, `chg`, `net` and `metrics` on the points. They still import.
- If the export fails part-way, the download is aborted rather than ending early.

## Time-range queries

`from` and `to` are epoch ms, `to` exclusive; only `/days` can leave them out. All read each track's **active version** unless noted.

| Endpoint                                 | Auth | Longest range | Returns                                                                                  |
| ---------------------------------------- | ---- | ------------- | ---------------------------------------------------------------------------------------- |
| `GET /days?tracks=a,b&from&to`           | any  | none          | Days with data: `{ day, count, distanceM? }`                                             |
| `GET /lines?tracks=a,b&from&to`          | any  | none          | Simplified lines per track and day, for drawing long ranges (`LinesResponse`)            |
| `GET /points?track=a&from&to`            | any  | 7 days        | Every point (`PointsResponse`)                                                           |
| `GET /points/detail?track=a&ts=`         | any  | n/a           | Everything about the raw point nearest `ts`, within an hour (`PointDetail`)              |
| `GET /readings?track=a&from&to`          | any  | 7 days        | Battery, network and sensor readings, including those taken without a fix                |
| `GET /segments?track=a&from&to&source=…` | any  | 31 days       | Visits and trips: `source=imported` (default), `pipeline` (found by processing) or `all` |

**`/days`**

- `byTrack=1` adds points per track. `order=desc` puts the newest first. `limit` is 400 by default, 20,000 at most.
- `limit=1` only finds the nearest day with data, in the viewer's timezone; its `count` is always 1.
- Otherwise, a processed track's days are in its **owner's** timezone. A track with no processed version yet is counted from raw points, in the viewer's.

**`/lines`**

- `{ lod, tracks: { [trackId]: { days: [{ day, parts }] } } }`. Each part is a list of `[lon, lat, t]`, `t` in epoch ms; `alt=1` adds the altitude as a fourth value where known.
- `lod=auto` (default) picks the detail by span: `hi` up to 7 days, `mid` up to 120, `lo` beyond. `lod=hi|mid|lo` forces one.
- `bbox=w,s,e,n` keeps only days that touch the box.
- A track with no processed version has no lines.

**`/points`**

- Raw points come instead with `raw=1`, or while the track has no processed version (`raw: true` in the response says so).
- `raw=1&detail=1` adds every raw field and the version's flags. `version=<id>` picks another kept version.

More in [10 Timeline & playback](10-timeline-and-playback.md).

## Health data

Your own steps, heart rate, cadence and power. Nobody else can read them, through a shared track or as an admin ([ADR 0022](adr/0022-fixes-readings-and-health.md)). (`/health` is the uptime check.)

| Endpoint                                                | Auth    | What it does                                                                                    |
| ------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `GET /health-data?metrics=hr,steps&from&to`             | any     | Whole records that overlap the range (at most 31 days). All metrics by default (`HealthRecord`) |
| `GET /health-data/summary`                              | any     | What's stored, per metric, source and origin                                                    |
| `DELETE /health-data?metric=&source=&origin=&confirm=1` | session | Delete one row of that summary. Without `origin`, only records that name none                   |

## Ingest

How a phone sends what it recorded. The device token says which device it is, and so which track: a batch never names one. The user needs `can_upload`.

| Endpoint                | Auth   | Body (1 to 1000 items)                                                      | Sent again                                                    |
| ----------------------- | ------ | --------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `POST /ingest/points`   | device | `{ points: IngestPoint[] }`                                                 | Same time on the track: a duplicate, the stored point stays   |
| `POST /ingest/readings` | device | `{ readings: [{ ts, data: { batt?, chg?, net?, pressure?, temp?, … } }] }`  | Same time: adds the keys it lacked, never changes one         |
| `POST /ingest/health`   | device | `{ records: IngestHealthRecord[] }`: a `value`, or `offsetsMs` and `values` | Same `externalId`: replaced only if its `modifiedAt` is newer |

```ts
interface IngestPoint {
  ts: number; // epoch ms of the fix, not of sending
  lat: number;
  lon: number;
  acc?: number; // accuracy, m
  alt?: number; // altitude, m
  vacc?: number; // vertical accuracy, m
  spd?: number; // m/s
  brg?: number; // degrees
  src?: "gps" | "fused" | "network" | "wifi" | "cell" | "passive" | "manual" | "unknown";
  act?: string; // activity, e.g. WALKING
  actConf?: number; // 0–100
  extra?: Record<string, unknown>; // anything else, kept as it is
  // The phone at that moment. Stored as a reading, not on the point:
  batt?: number;
  chg?: boolean;
  net?: "wifi" | "cell" | "none";
  metrics?: Record<string, number>;
}
```

All three answer `{ accepted, duplicates, rejected: [{ index, reason }], configRev }`, and the last two add `updated`. The phone fetches `/device/config` when `configRev` has changed.

- **A bad item doesn't fail the batch.** It's listed in `rejected` with a reason: `invalid` (wrong type or out of range), `not_finite`, `lat_range`, `lon_range`, `ts_future` (over 24 h ahead) or `ts_ancient` (before 2000).
- **Sending again is safe.** If the phone never got the answer it sends the same batch, everything comes back as a duplicate, and nothing is lost or counted twice.
- **After points are stored**, the live position moves on (through the [live filter](09-processing.md#live-filter)) and the track is queued for processing from the earliest new point, within about 30 s.

## Sync

Offline-first sync of places, notes, collections and folders ([ADR 0012](adr/0012-offline-sync-lww.md)). The client makes the IDs, and the last edit wins.

| Endpoint                          | Auth | What it does                                                         |
| --------------------------------- | ---- | -------------------------------------------------------------------- |
| `POST /sync`                      | any  | Push up to 500 changes                                               |
| `GET /sync?since=<cursor>&limit=` | any  | Pull what changed after `cursor` (500 rows by default, at most 1000) |

```ts
// POST /sync: { changes: SyncChangeIn[] } → { results }
interface SyncChangeIn {
  entity: "place" | "note" | "collection" | "folder";
  id: string; // client UUIDv7
  op: "upsert" | "delete";
  updatedAt: number; // when the user made the edit (ms)
  data?: PlaceData | NoteData | CollectionData | FolderData; // for upsert; geometry as GeoJSON
}
type Result = { id: string; status: "applied" | "stale" | "rejected"; reason?: string; server?: SyncRow };

// GET /sync → { changes: SyncRow[], cursor, hasMore }
interface SyncRow {
  entity: string;
  id: string;
  seq: number;
  updatedAt: number;
  deletedAt: number | null; // deleted rows come back too, with data null
  data: SyncData | null;
}
```

- **`applied`** if the row is new or `updatedAt` is newer than the stored one. **`stale`** if not: `server` has the current row. **`rejected`** has a reason: `invalid`, `reference` (points at something that isn't yours), `not_found`, `updated_at_future` or `error`.
- **Pull** until `hasMore` is false, then keep `cursor` for next time. Every write gives a row a new `seq`, the web's included, so phones pull web edits.
- **Fields left out of an update stay as they are** (`externalIds`, `collectionIds`, `placeId`, `icon`), so an editor that doesn't show them can't erase them. `style`, `description` and `system` are only pulled, and a place's `source` is set once, when it's created.
- **A new place or note with no collections** goes into My places.

## Collections, places, notes, lines & areas

The web's way to the same content. Collections hold places and notes, which can be in several, and their own lines and areas; folders hold collections ([ADR 0018](adr/0018-tracks-and-collections.md)). All of these take **any** credential and only touch your own content.

| Endpoint                           | What it does                                                               |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `GET /collections`                 | `{ folders, collections, placeSources }`, with counts of what's in them    |
| `GET /collections/:id/geojson`     | Everything in one collection, for the map (at most 20,000 of each kind)    |
| `POST /collections`                | Create. Names are unique within a folder                                   |
| `PATCH /collections/:id`           | `name`, `folderId`, `description`, `color`, `icon`, default `style`        |
| `POST /collections/:id/merge`      | `{ into }`: move everything to another collection and delete this one      |
| `DELETE /collections/:id`          | Delete it with its lines and areas. Its places and notes stay              |
| `POST /folders`                    | Create: `name`, `color`                                                    |
| `PATCH /folders/:id`               | Edit                                                                       |
| `DELETE /folders/:id`              | Delete. Its collections stay, outside any folder                           |
| `GET /places/list`                 | Search and filter: `q`, `collection` (or `none`), `folder`, `source`       |
| `GET /places/:id`                  | One place, with everything its source said (`PlaceDetail`)                 |
| `GET /places?place=<id>&note=<id>` | One place or note as GeoJSON, for "show on map"                            |
| `POST /places`                     | Create: `name`, `lat`, `lon`, `notes?`, `collectionIds?`                   |
| `PATCH /places/:id`                | `name`, `notes`, position, `style`                                         |
| `DELETE /places/:id`               | Delete                                                                     |
| `POST /places/collections`         | `{ placeIds, add?, remove?, keepInOne? }`: change membership in bulk       |
| `GET /notes/list`                  | Newest first: `q`, `collection` (or `none`), `folder`                      |
| `GET /notes/:id`                   | One note                                                                   |
| `POST /notes`                      | Create: `title` or `body`, `lat`, `lon`, `ts?`, `collectionIds?`           |
| `PATCH /notes/:id`                 | `title`, `body`, `ts`, position, `style`                                   |
| `DELETE /notes/:id`                | Delete                                                                     |
| `POST /notes/collections`          | `{ noteIds, add?, remove?, keepInOne? }`: change membership in bulk        |
| `GET /features/list?collection=`   | A collection's lines and areas, with length, area and bbox                 |
| `PATCH /features/:id`              | Move (`collectionId`) or `style`                                           |
| `DELETE /features/:id`             | Delete, for good                                                           |
| `POST /styles`                     | `{ places?, notes?, features?, style }`: style many at once; `null` clears |

- A new place or note with no `collectionIds` goes into My places, which can't be deleted or merged away.
- `keepInOne` leaves an item alone if it would end up in no collection. Those are counted in `kept`.
- Places from Google visits (`source=google-visit`) are listed only when `source` asks for them.

## Imports

Bringing in files from elsewhere ([08 Importers](08-importers.md)). The work happens in the worker; follow `status` ([lifecycle](08-importers.md#lifecycle)) with `GET /imports/:id` or the live stream.

| Endpoint                   | Auth     | What it does                                                                               |
| -------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `GET /importers`           | uploader | The formats Outside reads, their options, and where to get the files (`ImporterInfo`)      |
| `GET /imports`             | uploader | Your imports, newest first, at most 200                                                    |
| `GET /imports/inbox`       | admin    | Files and folders in `DATA_DIR/inbox`                                                      |
| `POST /imports`            | uploader | Multipart upload of files or folders, or `{ inboxPath }` (admin session). Starts analysing |
| `GET /imports/:id`         | uploader | One import: what was found, progress, results (`ImportDto`)                                |
| `POST /imports/:id/run`    | uploader | Import it, when `ready`: which source goes to which track (`RunImportRequest`)             |
| `POST /imports/:id/cancel` | uploader | Stop it. A run first removes what it had written. Files are kept                           |
| `POST /imports/:id/retry`  | uploader | Take a `cancelled` import back to `ready` (or to analysing, if that never finished)        |
| `DELETE /imports/:id/data` | uploader | **Undo**: remove everything it wrote ([what goes](04-data-model.md#what-deleting-does))    |
| `DELETE /imports/:id`      | uploader | Remove the record. `409` while it still holds data: undo it first                          |

In a run request, each source found in the files maps to `{ kind: "new", name, sourceType, color?, group? }`, `{ kind: "existing", trackId }` or `{ kind: "skip" }`. Sources with the same `group` share one new track ([08](08-importers.md#sources-that-hand-off)). A source you don't map goes to the track it went to last time, or to a new one.

## Live (SSE)

| Endpoint                      | Auth | What it does                                                |
| ----------------------------- | ---- | ----------------------------------------------------------- |
| `GET /live?tracks=a,b`        | any  | Latest position of each track (`{ items: LivePosition[] }`) |
| `GET /live/stream?tracks=a,b` | any  | The same as it changes, as `text/event-stream`              |

Without `tracks`, both cover every track you can see.

| Event      | Data                                             | Sent when                                                                 |
| ---------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| `position` | `{ trackId, ts, lat, lon, acc, spd, brg, batt }` | The live position moves on                                                |
| `version`  | `{ trackId, versionId, status }`                 | Processed data changed: `ready` (another version) or `updated` (added to) |
| `import`   | `{ importId, ownerId, status, progress }`        | Your own import progresses                                                |

A comment is sent every 25 s to keep the connection open. The server ends the stream when what you may see changes (someone shares or unshares a track); reconnecting picks up the new access.

## System

| Endpoint          | Auth | What it does                                                                                                    |
| ----------------- | ---- | --------------------------------------------------------------------------------------------------------------- |
| `GET /health`     | none | `{ ok, db, redis, version, uptimeS }`. `503` if the database or Redis is down. Phones use it to find the server |
| `GET /map-config` | any  | Tile, glyph and sprite URLs, from env ([12](12-maps-and-themes.md))                                             |

## Not built yet

Designed, each with the [step](15-build-order.md) that brings it:

| Endpoint                                                                                         | Step       |
| ------------------------------------------------------------------------------------------------ | ---------- |
| `DELETE /tracks/:id/points?from&to&confirm=1`: delete a time range of raw points                 | 4 leftover |
| `GET /activities`, `GET /activities/:id`: workouts, and one with its series                      | 5          |
| `months=` and `year=` on range queries; a tight `bbox` raising the LOD; `/lines` cached in Redis | 5          |
| `/integrations`, their mappings, test and backfill ([13](13-home-assistant.md))                  | 6          |
| `GET /cells`: heatmap and fog of war                                                             | 7          |
| `GET /places/suggestions`: places you often visit but haven't saved                              | 7          |
