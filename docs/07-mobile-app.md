# 07: Mobile app (Android)

The app has two equal jobs:

1. **Record location reliably.** This lives in our own Kotlin Expo module, **`outside-tracker`**, which keeps working when JS isn't running.
2. **Be a map.** A map-first UI for your tracks, playback, places and notes. Notes and places can be created offline and sync later.

Android only. See [ADR 0010](adr/0010-android-expo-native-tracker.md).

## App structure

The map is the home screen and always what the app opens on. Settings is a panel that slides in over it from the left, and Notes & Places and Map layers slide in from the right; Back (or their ✕, on the map's side) closes them, and the right-hand panels can also be dragged away to the right. They're Expo Router stack screens in the `(paired)` group, whose layout sends an unpaired phone to pairing and keeps the map beneath any panel (`unstable_settings.anchor`). The right-hand panels are transparent modals with no native animation: each slides itself in and out, and follows the drag, in JS (`src/sidePanel.tsx`; Android's native stack has no swipe to go back), so the map shows beneath while one is dragged. After pairing, the app opens Settings over the map, to switch tracking on and grant its permissions.

| Screen                     | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Map** (home)             | MapLibre map whose theme follows the phone's light/dark mode (each mode's theme is set in Settings; [12 Maps & themes](12-maps-and-themes.md)), a day at a time or several (a week, a month, a year or any range of days): your processed tracks, and the places and notes of the collections that are on, with the web's markers and labels (My places and lists of favourites until you pick others in the Map layers panel; [12](12-maps-and-themes.md#markers)). Long-press creates a note or place at that point. Your location dot has an arrow for the direction of travel while you move, and the day sheet, along the bottom as on the web, ends with a row showing the live speed, heading (compass point and bearing) and altitude, with whether it's rising or falling. The dot, that row and the locate button all use the tracker's latest fix: the tracker is the app's only location source, so the map asks Android for nothing more, and the dot shows while tracking is on and moves with each recorded fix. In the background the app ignores new fixes and catches up when it comes back. Drag the sheet up (or tap its handle or the title) for Day · Week · Month · Year presets, a month calendar heatmap, by distance or points, and the year's histogram by week ([10](10-timeline-and-playback.md#range-selection-time-picker-partly-built)); tap a day to show it, or long-press a day and tap another to show the days between them. Up to three days are drawn from their points, longer spans from the server's day lines, as on the web. The top corners open the panels (⚙ Settings on the left, Notes & Places and Map layers on the right), with the credits (MapLibre's attribution dialog) beneath Settings and the compass beneath the right-hand two, the same small buttons as the rest of the map's; the compass shows only while the map is rotated, and tapping it turns north up. Two fingers rotate the map but don't tilt it. The status bar's icons follow the map theme while the map shows (dark icons on a light map, light on a dark one) rather than the phone's mode. Shows every track you can read for the days shown (your devices, imports and tracks shared with you), each in its own colour, with arrows that step by the selection's unit (a day, a week, a calendar month…) and buttons that jump to the previous/next one with data. Unsent local fixes continue the phone's own line in the same colour, faded, so today's track looks complete even offline. Once uploaded they join the solid line straight away, from the phone's own copy, until the server has processed them. Planned: collections' lines and areas, per-track show/hide and colouring like the web (the phone catch-up), and playback and the rest of the time picker, such as several months at once and quick picks (step 5, [10](10-timeline-and-playback.md)) |
| **Settings** (left)        | Tracking: on/off, mode selector and the last fix (time, accuracy, speed, battery). **What this phone sends**: phone readings and health data ([below](#what-the-phone-sends)). **Permissions & health**: the health checklist rolled up to one line that says OK when every check passes, and opens by itself when one doesn't. Uploads: the queue (unsent count, oldest unsent, rejected), the last upload result, the upload policy, upload now and retry rejected. The map theme for light and dark mode, notes & places sync (last sync, sync now), server and device (the server, this device and its track; unpair, or re-pair here or by scanning a new code), and troubleshooting: debug log viewer and **Export queue** (writes unsent and dead-letter fixes as NDJSON through the share sheet)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Notes & Places** (right) | Lists of notes and of places. Create, edit and delete offline. Each item shows its sync state (synced, pending, conflict); pull down to sync now. The + button adds a note or a place (whichever list shows) at the tracker's latest fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Map layers** (right)     | The collections whose places and notes the map shows, each with its colour; **Defaults** goes back to My places and lists of favourites. Planned: tracks' show/hide                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Health checklist (Settings panel)

Rolled up under **Permissions & health**: one line, OK when every row passes. Each row shows ✅ or ⚠️ with a button that fixes it:

- Precise location permission
- Background location ("Allow all the time")
- Notification permission (Android 13+; the foreground service needs a visible notification)
- Battery optimisation exemption (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` intent)
- Foreground service running (if tracking is on)
- Location services enabled
- Recent fix: shows the last fix's age (⚠️ only while recording with no fix yet: a still phone records none, so an old fix isn't a problem)
- Server reachable / last successful upload
- Auth status (⚠️ `auth_blocked` → Re-pair)

The same data goes to the server in `POST /device/heartbeat` (stored as the device's `last_status`); the web **Devices** page shows battery, app version and the queue, and warning about the rest there is planned.

## `outside-tracker` native module

An Expo Module in `apps/mobile/modules/outside-tracker`, written in Kotlin with the classic `Module`/`ModuleDefinition` API (still fully supported in SDK 58 alongside the new annotation-based "v2" API). It owns everything that must survive without the JS runtime.

| File                                    | Role                                                                                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TrackerService.kt`                     | Foreground service (`type=location`): FusedLocationProviderClient, modes, auto switching, live notification (no Stop action)                       |
| `FixStore.kt`                           | `SQLiteOpenHelper` (WAL) holding `fixes`, `dead_letter`, `upload_log` and `event_log`                                                              |
| `Upload.kt`                             | `UploadScheduler` (WorkManager constraints and debounce) and `UploadWorker` (probe, batches, dead-letter, auth-blocked, config refresh, heartbeat) |
| `BootReceiver.kt`                       | Restarts tracking after a reboot or app update                                                                                                     |
| `TrackerPrefs.kt` + `KeystoreCrypto.kt` | Settings, plus the device token encrypted with AES-256-GCM using a non-exportable Android Keystore key                                             |
| `Platform.kt`                           | `HttpURLConnection` client; battery, network and permission checks                                                                                 |
| `TrackerConfig.kt`                      | The remote config's shape and defaults (modes, upload policy)                                                                                      |
| `TrackerBus.kt`                         | In-process events from the service and uploader to the JS module                                                                                   |
| `OutsideTrackerModule.kt`               | JS API and events                                                                                                                                  |

Differences from the original design, to keep dependencies down:

- **Plain `SQLiteOpenHelper` instead of Room.** No annotation processing.
- **`HttpURLConnection` instead of OkHttp.** It honours the network security config, so user CAs and cleartext work.
- **A small Keystore AES-GCM helper instead of EncryptedSharedPreferences**, which is deprecated.
- **TOFU certificate pinning for self-signed servers is deferred.** Installing your internal CA on the phone covers HTTPS until then.

```mermaid
flowchart LR
  FLP["FusedLocationProviderClient"] --> SVC["TrackerService<br/>(foreground, type=location)"]
  SVC --> STORE[("FixStore<br/>SQLite, WAL")]
  SVC --> SCHED["UploadScheduler"]
  SCHED --> WM["WorkManager<br/>UploadWorker"]
  WM --> STORE
  WM --> HTTP["HttpURLConnection<br/>(network security config)"]
  HTTP --> API["/api/v1/ingest/points"]
  BOOT["BootReceiver<br/>BOOT_COMPLETED, MY_PACKAGE_REPLACED"] --> SVC
  PREFS[("TrackerPrefs<br/>token AES-GCM via Keystore, config, enabled")] --> SVC
  PREFS --> WM
  JS["JS API + events"] <--> SVC
  JS <--> STORE
```

### Tracking modes

| Mode          | LocationRequest                                                        | Use                                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`         | none                                                                   | Service stopped                                                                                                                                            |
| `significant` | `PRIORITY_BALANCED_POWER_ACCURACY`, interval 5 min, min distance 100 m | Low battery, everyday                                                                                                                                      |
| `move`        | `PRIORITY_HIGH_ACCURACY`, interval 5–10 s, min distance 10 m           | Trips, walks, accurate tracks                                                                                                                              |
| `auto`        | Switches between the two                                               | Starts in `significant`. Switches to `move` when a fix shows speed > 1.5 m/s or a jump of > 100 m. Drops back after N min (default 5) within a 50 m radius |

The app labels the modes **Saver** (`significant`), **Auto** (`auto`) and **Precise** (`move`). All the numbers can be changed in `config.modes` (pushed from the server, see [Remote config](#remote-config)). Later, `auto` can use the Activity Recognition Transition API for cheaper motion detection ([15 Build order](15-build-order.md#ideas)).

### FixStore (SQLite)

```sql
CREATE TABLE fixes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,      -- epoch ms of the fix
  lat REAL NOT NULL, lon REAL NOT NULL,
  acc REAL, alt REAL, vacc REAL, spd REAL, brg REAL,
  src TEXT, batt INTEGER, chg INTEGER, net TEXT,
  mode TEXT,
  created_at  INTEGER NOT NULL,
  uploaded_at INTEGER,               -- NULL = unsent
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT
);
CREATE INDEX fixes_unsent ON fixes(uploaded_at, ts);
-- version 2: readings (battery, network, air pressure), and which queue a dead letter came from
CREATE TABLE readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,               -- the fix's time when taken with one
  data TEXT NOT NULL,                -- JSON by METRICS key
  created_at INTEGER NOT NULL, uploaded_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT
);
CREATE TABLE dead_letter (id INTEGER PRIMARY KEY, fix_json TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'fix');
CREATE TABLE upload_log  (id INTEGER PRIMARY KEY, started_at INTEGER, finished_at INTEGER, count INTEGER, http_status INTEGER, result TEXT);
CREATE TABLE event_log   (id INTEGER PRIMARY KEY, ts INTEGER, level TEXT, tag TEXT, msg TEXT);  -- ring buffer, 5000 rows
```

Rules:

1. **Every fix is inserted before anything else happens**, inside the location callback, with WAL mode on.
2. Rows with `uploaded_at IS NULL` are **never deleted**, readings included.
3. Sent rows are pruned after `config.retainSentDays` (default 30). Until then they're used for the local map.
4. Rejected rows move to `dead_letter` with the server's reason. They're never discarded, can be exported, and can be manually retried from Settings.

### Upload

Triggers:

- after each new fix, debounced by `config.upload.minIntervalS` (default 60 s), except under `daily` and `manual`;
- the periodic WorkManager job: every 15 min (WorkManager's minimum), or every 24 h under `daily`; none under `manual`;
- **Upload now** in the app.

Readings go after the fixes, in the same run, to `POST /ingest/readings`. A server without that endpoint (404) leaves them queued until it's upgraded, and Settings says so.

Uploads after a fix go through one unique `UploadWorker` (`ExistingWorkPolicy.KEEP`, so a pending run absorbs the next), constrained to `NetworkType.CONNECTED`, plus `UNMETERED` if the upload policy is `wifi`, or charging if it's `charging`. A run waiting on its constraints starts when the network (or charger) comes back. The periodic job is separate unique work under the same constraints. **Upload now** replaces any pending run with an immediate one that needs only a network, whatever the policy.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Probe: trigger
  Probe --> Idle: policy not met
  Probe --> Backoff: GET /health fails (not on home network / VPN)
  Probe --> Sending: reachable
  Sending --> Sending: 2xx → mark batch sent, more unsent
  Sending --> Idle: 2xx and queue empty
  Sending --> DeadLetter: 2xx with rejected[] → move those rows
  DeadLetter --> Sending
  Sending --> Shrink: 413
  Shrink --> Sending: halve batch size
  Sending --> AuthBlocked: 401 / 403
  Sending --> Backoff: network error / 5xx / timeout
  Backoff --> Idle: wait (30 s doubling to 30 min)
  AuthBlocked --> Idle: re-paired
```

- Batches hold up to `config.upload.batchSize` (default 500) of the **oldest unsent** fixes. Batches carry no track: the server files them under the device's own track.
- If the response contains a new `configRev`, the worker fetches `GET /device/config` and applies it.
- In `AuthBlocked` tracking continues and fixes keep queueing. Only uploading pauses.

Upload policies (`config.upload.policy`):

| Policy           | Behaviour                                 |
| ---------------- | ----------------------------------------- |
| `auto` (default) | Any network, at most every `minIntervalS` |
| `wifi`           | Unmetered networks only                   |
| `charging`       | Only while charging                       |
| `daily`          | Once a day, on any network                |
| `manual`         | Only on Upload now                        |

The app labels them **Any**, **Wi-Fi**, **Charger**, **Daily** and **Manual**. The heartbeat is sent by the uploader, so under `daily` the web's last seen, battery and queue also update once a day.

### What the phone sends

**Settings → What this phone sends** chooses what's recorded besides the location, saved as `config.collect` ([Remote config](#remote-config)). Off means it isn't recorded or read at all, not just not sent. A change applies on the phone at once, even offline: it's kept as pending until the server has it, and until then it beats the server's copy, so something switched off can't come back on.

#### Phone readings

Battery & charging, network and air pressure (all on by default) are [readings](04-data-model.md#device_readings):

- **With a fix:** battery and network are written with the fix. The barometer is read just after it's stored, within 2 s, and kept as a reading at the fix's time. The server merges the two.
- **While still:** `StillReadingReceiver` takes a reading every 15 minutes (or 30, 60, or never) from an `AlarmManager` alarm that also fires in Doze, while tracking is on. It waits that long after the last fix, so there are none while moving. Android decides the exact moment.

A new sensor needs an entry in `METRICS`, a switch in `CollectConfig`, and its reading here; no migration on either side.

#### Health Connect

Steps and heart rate come from [Health Connect](https://developer.android.com/health-and-fitness/health-connect), which holds what watches, apps and the phone itself write (`HealthSync.kt`). Both are off by default. They go to the user's own `health_records`, never to a track ([ADR 0022](adr/0022-fixes-readings-and-health.md)).

- **Sources:** turning a metric on asks for access, then lists the apps that have written it, all ticked. One that turns up later is listed unticked. Ticking it reads its last 30 days. Health Connect counts the phone's own steps on Android 14 with recent updates, once an app may read steps; that source is "This phone" (`PHONE_SOURCE`), under whichever package name it uses.
- **Health Connect is the queue.** Nothing is copied to the phone's own storage except a bookmark per metric, which moves only once the server has confirmed what came before it. Repeats change nothing on the server. An unused bookmark runs out after 30 days; the last 30 are then read again.
- **When:** hourly, daily, or only on Upload now, in a WorkManager job of its own (`outside-health`) under the upload policy's constraints, so catching up never holds up fixes. A run stops after 7 minutes and the next goes on from there. Without the background permission it's read when the app is opened.
- **History:** the first read reaches back 30 days. **Include older history** asks for the extra permission and reads everything.
- **Edits carry over, deletions don't:** Health Connect tidies up after itself, and that mustn't erase your history. Delete on the web's Health data page.
- Records the server rejects are named in the debug log and stay in Health Connect.
- **Permission screens:** from Android 14 these are runtime permissions, asked for with React Native's `PermissionsAndroid`; before that, the Health Connect app has its own screen. (Expo's activity launcher never gets the answer to runtime permissions, so it's used only for the second.) `HealthPrivacyActivity` is the privacy page Android requires before it grants any of them.

### Restart and survival

- **Boot:** `BootReceiver` handles `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`, and restarts the service if `enabled` was true. Starting a location foreground service from the background needs `ACCESS_BACKGROUND_LOCATION` to be granted. **Verify** this against the target Android version (14/15 rules on starting foreground services in the background).
- **Process death:** the service is `START_STICKY`. Its notification shows the activity, the last fix's coordinates and accuracy (±m), and the pending count, and has no Stop action: recording is stopped in the app.
- **Doze and OEM battery killers:** the battery optimisation exemption and the health checklist cover these. The reliability test plan includes Doze.

### Remote config

`devices.config` (set through `PATCH /devices/:id`; an editor on the web Devices page is planned) has this shape:

```json
{
  "mode": "auto",
  "modes": {
    "significant": { "intervalS": 300, "minDistanceM": 100 },
    "move": { "intervalS": 5, "minDistanceM": 10 },
    "auto": { "moveSpeedMps": 1.5, "stillMinutes": 5, "stillRadiusM": 50 }
  },
  "upload": { "policy": "auto", "minIntervalS": 60, "batchSize": 500 },
  "retainSentDays": 30,
  "heartbeatMinutes": 30,
  "collect": {
    "battery": true,
    "network": true,
    "pressure": true,
    "stillMinutes": 15,
    "health": {
      "steps": { "on": false, "sources": [] },
      "hr": { "on": false, "sources": [] },
      "history": false,
      "send": "hourly"
    }
  }
}
```

A device saved before a setting existed gets its default (`withConfigDefaults`).

The phone saves changes made in its own Settings (mode, upload policy, what it sends) with `PATCH /device/config`, using its device token. That bumps `configRev`. The web saves with `PATCH /devices/:id`. Whichever copy has the higher `configRev` wins: the uploader pulls `GET /device/config` whenever an ingest response reports a newer rev.

### JS API (`modules/outside-tracker/index.ts`)

```ts
start(): Promise<TrackerStatus>; stop(): Promise<TrackerStatus>;
setMode(mode: "off" | "significant" | "move" | "auto"): Promise<TrackerStatus>;
getStatus(): Promise<TrackerStatus>;   // paired, enabled, running, mode, authBlocked, lastFix, lastUpload, queue, permissions, config
getQueueStats(): Promise<{ unsent; deadLetter; oldestUnsentTs; total }>;
getFixes(from: number, to: number, limit: number): Promise<StoredFix[]>; // local history for the map (+ uploaded flag)
flushNow(): Promise<boolean>;          // Upload now; also clears auth_blocked for one retry
retryDeadLetter(): Promise<number>;    // move rejected fixes back into the queue
exportQueue(): Promise<string>;        // file:// URI of NDJSON (unsent + dead letter) for the share sheet
setCredentials(server, token, deviceId, trackId): Promise<boolean>;
clearCredentials(): Promise<boolean>;  // unpair; queued fixes are kept
getCredentials(): Promise<{ server; token; deviceId; trackId } | null>;
setConfig(configJson: string, rev: number): Promise<TrackerStatus>;
setCollect(collectJson): Promise<TrackerStatus>; // what to send: applies at once, saved to the server when it can be
getHealthStatus(), refreshHealthSources(metric), openHealthConnect(); // access, sources and the last run
healthPermissions(…), requestHealthPermissions(…); // use askForHealth() in src/health.ts
appOpened(): Promise<boolean>;         // reads health data that's due
getEvents(limit), getUploads(limit);   // debug log, upload history
openBatteryOptimizationSettings(), openAppSettings(), openLocationSettings();
// events
addListener("onFix" | "onStatus" | "onUpload", cb);
```

The tracker is the app's only location source. The map's location dot, its live speed, heading and altitude row, and its locate button read the tracker's latest fix through `src/location.ts`, which takes `getStatus().lastFix` and then follows `onFix` and `onStatus`. MapLibre's `UserLocation` isn't used: it ran a second high-accuracy GPS request once a second while the app was open, and its dot could be left at an old position after the app had been in the background. Screens follow the tracker's events only while the app is in the foreground (`useAppActive` in `src/hooks.ts`). In the background they ignore them, since the tracker keeps recording without them, and catch up when the app comes back.

## JS app data (expo-sqlite)

A separate database from FixStore, in `outside.db` (0.3 and earlier used `outside-app.db`, with older column names; 0.4 doesn't read it, [ADR 0021](adr/0021-fresh-start.md)):

- **Mirror tables** `notes` and `places`. Same fields as the server, plus `sync_state` (`synced` \| `pending` \| `conflict`) and `sync_error`. Places and notes keep their collections (`collection_ids`) and own `style`; collections and folders are stored as they arrive in `synced_misc`, which the map reads. The map's picked collections are in `meta` (`map_collections`; `src/mapCollections.ts`).
- **`outbox`** (`seq`, `entity`, `entity_id`, `op`, `updated_at`, `payload`). Only the newest change per entity is kept, since each change is a full row and the last write wins.
- **`meta`** (`sync_cursor`, `last_sync_at`, `sync_device`, `map_theme_light`, `map_theme_dark`).
- **`lines_cache`** (later, with step 5): cached `/lines` and `/days` responses so playback and history work offline.

Code: `src/db.ts` (schema), `src/content.ts` (local CRUD + outbox), `src/sync.ts` (engine).

The sync engine runs on app foreground, NetInfo reconnect, after a local edit (debounced) and on manual pull-to-refresh:

1. Push the outbox (`POST /sync`). `applied` deletes the outbox row. `stale` overwrites the local row with the server's copy and shows a short "updated elsewhere" toast. `rejected` marks the item `conflict` for the user to fix.
2. Pull (`GET /sync?since=cursor`) until `hasMore` is false.

Pairing a different device than `sync_device` (another server, one that was reset, or a new device) clears the mirror and the cursor first, so the next sync pulls everything. Unsent edits in the outbox stay and are pushed. Re-pairing the same device keeps everything.

## Permissions (module manifest + config plugin `plugins/withOutsideAndroid.js`)

- `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`
- `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`
- `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`
- `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`
- `INTERNET`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `CAMERA` (QR)
- `health.READ_STEPS`, `READ_HEART_RATE`, `READ_HEALTH_DATA_IN_BACKGROUND`, `READ_HEALTH_DATA_HISTORY`: asked for only when a health switch is turned on

The permissions, the service and the boot receiver are declared in the module's own `AndroidManifest.xml` and merged at build time. The config plugin adds `network_security_config.xml`, which trusts user CAs ([05](05-auth-and-permissions.md#tls-private-ca-and-self-signed-endpoints)) and **permits cleartext HTTP**, so a LAN test server works. The app warns when the paired server is `http://`. It also sets the minimum Android version to 8 (API 26), which Health Connect's library needs. Expo Router provides the `outside://` scheme for pairing links. Expo's default storage permissions are blocked in `app.config.ts`.

Runtime permission flow: fine location → (explain) background location (opens settings) → notifications → battery exemption. Each step can be retried from the health checklist.

## Builds (EAS)

Step-by-step instructions (setup, installing on a phone, dev client, checking a native change) are in [apps/mobile/README.md](../apps/mobile/README.md). This section records the design.

`apps/mobile/eas.json`:

```json
{
  "cli": { "version": ">= 16.0.0", "appVersionSource": "remote" },
  "build": {
    "development": {
      "developmentClient": true,
      "distribution": "internal",
      "autoIncrement": true,
      "android": { "buildType": "apk" }
    },
    "preview": { "distribution": "internal", "autoIncrement": true, "android": { "buildType": "apk" } },
    "production": { "autoIncrement": true, "android": { "buildType": "apk" } }
  }
}
```

- **EAS project:** `@tgxn/outside` (project ID in `app.config.ts`). App ID `net.tgxn.outside`. Version codes are managed remotely and auto-incremented, shared by every profile, so each build installs over the last whatever its profile.
- **Version name:** `app.config.ts` reads it from `apps/mobile/package.json`, which is `0.0.0-dev` in the repo. Only release builds carry a real one; the release workflow stamps the release's version in first ([14 Deployment](14-deployment.md#releases)).
- **Releases:** running the release workflow with a version builds the `production` profile in GitHub Actions and attaches the APK to the GitHub Release. By default it runs `eas build --local` on the GitHub runner; `APK_BUILD_ON_EAS=true` moves it to EAS's servers. Either way the keystore is the one EAS holds, so release APKs install over preview builds and the other way round.
- `yarn workspace @outside/mobile build:preview` (= `eas build -p android --profile preview`) builds an installable release APK. Install it from the EAS link or QR code; this also works for a partner's phone. **Always install EAS-signed builds**, so updates keep the same signing key; an APK signed differently would need an uninstall, which wipes the phone's queue.
- `yarn workspace @outside/mobile build:dev` builds the dev client for live JS reloading (`yarn workspace @outside/mobile start`).
- **No local builds** on a developer machine. Everything is built by EAS (or by `eas build --local` on a GitHub runner for releases), so no JDK or Android SDK is needed. A native change is checked by installing its preview build (on a spare phone first when possible).
- **The signing key can't change.** Every installed copy is signed with the EAS-held keystore, and an APK signed with another key won't install over it. Keep an offline backup (`eas credentials -p android` → download the keystore). The release workflow refuses to publish an APK whose certificate doesn't match the `APK_CERT_SHA256` repository variable.
- **R8:** preview builds are minified release builds; dev client builds aren't, so they can't catch R8 stripping something that's only reached by reflection. Keep rules for the tracker and its dependencies are in `modules/outside-tracker/android/proguard-rules.pro`, applied as consumer rules. One rule is there because WorkManager's Room 2.6 rules don't keep `WorkDatabase_Impl()` under R8 full mode, which made the app crash on launch.

## Reliability test plan

Run these before trusting the app over OwnTracks, and again after any tracker change. Setup steps and a results table: [notes/phone-testing.md](notes/phone-testing.md).

| #   | Scenario                                             | Pass criteria                                                                                                    |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | Airplane mode for 2 h while moving, then back online | Every fix from the period is uploaded and the server count matches the local count                               |
| 2   | Server stopped for 24 h                              | Queue grows, nothing is dropped, everything uploads in order when the server returns, duplicates = 0 or harmless |
| 3   | Kill the app from recents while tracking             | The service keeps running (notification visible), no gaps                                                        |
| 4   | Reboot the phone                                     | Tracking resumes after boot without opening the app                                                              |
| 5   | Doze: screen off and stationary overnight, then walk | Fixes resume within one interval of moving                                                                       |
| 6   | Off-VPN all day                                      | Probe fails quietly, queue holds, uploads on reconnect                                                           |
| 7   | Revoke the device token on the web                   | `auth_blocked` shown, queue keeps growing, re-pair uploads everything                                            |
| 8   | Seven days side-by-side with OwnTracks               | Outside's point coverage is at least OwnTracks', no unexplained gaps over 15 min while moving                    |
| 9   | Battery                                              | Under 5%/day in `auto` on a typical day (compare with OwnTracks)                                                 |
| 10  | Update over the previous version with fixes queued   | The queued fixes are still there and upload                                                                      |
| 11  | Still overnight, screen off                          | Battery, network and pressure readings about every 15 min on the web                                             |
| 12  | Steps and heart rate on, app closed for a day        | Counts match Health Connect; unticked sources and switched-off items are absent                                  |
