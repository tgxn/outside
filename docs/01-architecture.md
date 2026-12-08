# 01: Architecture

## Components

```mermaid
flowchart LR
  subgraph Phone["Android phone"]
    TRK["outside-tracker (Kotlin)<br/>foreground service + fix store + uploader"]
    APP["Outside app (Expo JS)<br/>map, notes, playback"]
    TRK <--> APP
  end

  subgraph Server["outside container"]
    API["Express API<br/>/api/v1 + static web"]
    WRK["Workers (Bee-Queue)<br/>import, process, ha-backfill"]
  end

  PG[("Postgres + PostGIS<br/>system of record")]
  RD[("Redis<br/>sessions, queues, live, cache")]
  WEB["Web app<br/>React + Vite + MapLibre"]
  HA["Home Assistant"]
  MQ["mosquitto<br/>(existing)"]
  TILES["OSM tile servers<br/>raster + vector"]

  TRK -- "HTTPS batches<br/>(device token)" --> API
  APP -- "REST, sync" --> API
  WEB -- "REST, SSE" --> API
  API --> PG
  API <--> RD
  WRK --> PG
  WRK <--> RD
  API -- "device_tracker<br/>(MQTT discovery)" --> MQ --> HA
  WRK -- "WebSocket + REST pull" --> HA
  WEB --> TILES
  APP --> TILES
```

### Process roles

The server is a single codebase and image. `ROLE` picks what runs:

| ROLE            | Runs                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------- |
| `all` (default) | API + workers in one process                                                             |
| `api`           | HTTP only                                                                                |
| `worker`        | Bee-Queue processors, the 30 s processing tick (and the HA WebSocket connection, step 6) |

Start with `all`. Split into separate containers only if heavy imports or full re-runs slow the API down.

### Storage responsibilities

| Store                  | Holds                                                                                                                | Loss impact                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **Postgres + PostGIS** | Everything durable: users, tracks, devices, raw points, versions, day summaries, collections, places, notes, imports | Critical (operator backups)                                       |
| **Redis**              | Web sessions, pairing codes, Bee-Queue jobs, live positions, tracks waiting for processing, login throttling         | Low. Users re-login, queued jobs are re-queued, caches rebuild    |
| **Disk (`DATA_DIR`)**  | Uploaded import files, the import inbox                                                                              | Low once an import has run                                        |
| **Phone SQLite**       | Unsent fixes (until the server confirms) and the offline outbox for notes and places                                 | Critical until uploaded, so the tracker never deletes unsent rows |

MQTT is a **transport only**; it's used to push positions to Home Assistant. See [ADR 0002](adr/0002-postgis-store-redis-ephemeral-mqtt-transport.md).

## Data flows

### Live ingest (phone → server)

```mermaid
sequenceDiagram
  participant FS as Fused location
  participant T as outside-tracker
  participant DB as Phone SQLite
  participant API as Express API
  participant PG as Postgres
  participant R as Redis
  participant HA as HA via MQTT

  FS->>T: location fix
  T->>DB: INSERT fix (before anything else)
  Note over T: WorkManager: network + server reachable
  T->>API: POST /ingest/points (≤500, ts order)
  API->>PG: INSERT … ON CONFLICT DO NOTHING
  API->>R: live filter → live:{trackId}, PUBLISH live
  API->>R: summary:dirty[trackId] = min(earliest new ts)
  API-->>T: 200 {accepted, duplicates, rejected, configRev}
  T->>DB: mark sent (rejected → dead_letter)
  R-->>HA: (if ha_publish) newest point → MQTT device_tracker
```

The fix is written to the phone's SQLite before anything else. The phone marks rows sent only after a 2xx response. Re-sends are harmless because of the `(track_id, ts)` primary key. Details in [06 API](06-api.md#ingest) and [07 Mobile app](07-mobile-app.md).

### Background processing

```mermaid
flowchart TD
  ING["Live ingest wrote points"] --> DEB["summary:dirty hash<br/>trackId → earliest new ts"]
  DEB -->|"worker tick, every 30 s"| INC["Incremental run<br/>window = earliest ts − padding … now"]
  CFG["Config saved, 'Re-run' clicked, an import or undo,<br/>a timezone change, a new pipeline version"] --> FULL["Full re-run job (process queue)<br/>new track_version (building)"]
  INC --> PIPE["@outside/pipeline stages"]
  FULL --> PIPE
  PIPE --> OUT["processed_points, point_flags,<br/>segments, track_days"]
  FULL -->|"on success"| ACT["tracks.active_version_id = new version<br/>prune old versions"]
```

- **Incremental** jobs write into the _active_ version and only touch the affected window and days.
- **Full re-runs** build a _new_ version, then switch over in one step. Several requests for one track collapse into one run (`proc:full:{trackId}`), and one run per track holds `proc:lock:{trackId}`. When the worker starts it queues a full run for every track never processed or processed by an older `PIPELINE_VERSION`. There's no cron.

See [09 Processing](09-processing.md).

### Import job

1. The user uploads files on the web (or drops them in the inbox). An `imports` row is created and an **analyse** job runs. It detects the format, then scans for devices, counts and date range, and builds a preview sample.
2. The user reviews the analysis and maps each detected device to a new or existing track. They set options and press **Run**.
3. The **run** job streams the files through the importer into bulk inserts. Every row carries `import_id`. Progress goes over SSE.
4. Each touched track gets a full processing run queued. A cancelled run removes what it wrote; a run cut short by a worker restart is picked up again.
5. **Undo** deletes everything with that `import_id`, then re-processes the affected tracks.

See [08 Importers](08-importers.md).

### Range query and playback

```mermaid
sequenceDiagram
  participant UI as Web / app
  participant API as Express API
  participant PG as Postgres
  UI->>API: GET /days?tracks=a,b&from&to&byTrack=1
  API->>PG: SELECT … FROM track_days (active versions)
  API-->>UI: days with data (histogram)
  UI->>API: GET /lines?tracks=a,b&from&to&lod=auto (one request per year)
  API->>PG: SELECT line_mid FROM track_days …
  API-->>UI: per-day [lon, lat, t] parts
  Note over UI: render lines (playback, planned, interpolates by t)
```

See [10 Timeline & playback](10-timeline-and-playback.md).

### Offline notes and places sync (phone ↔ server)

The phone writes notes and places locally with client-generated UUIDv7s and queues the changes in an outbox. When the server is reachable it sends `POST /sync`, then pulls `GET /sync?since=<seq>`. The newest `updated_at` wins. See [06 API](06-api.md#sync) and [ADR 0012](adr/0012-offline-sync-lww.md).

### Home Assistant (planned, step 6)

- **Push:** for tracks with `ha_publish`, the newest live-filtered point is published as an MQTT discovery `device_tracker`.
- **Pull:** the worker keeps a WebSocket open to HA. `state_changed` events for mapped entities become points on those entities' tracks. A REST history backfill runs on demand.

See [13 Home Assistant](13-home-assistant.md).

### Live updates (SSE)

`GET /api/v1/live/stream` is a Server-Sent Events stream. Events come from the Redis pub/sub channel `live`:

| Event      | Payload                                                       |
| ---------- | ------------------------------------------------------------- |
| `position` | The latest point of a track, through the live filter          |
| `import`   | Import status and progress, sent only to the import's owner   |
| `version`  | A processing version finished (the web doesn't act on it yet) |

The web app subscribes while it's open. The phone app doesn't use SSE; it refreshes on focus and after syncing.

## Network topology

- The `outside` container shares the compose project's network with Postgres and Redis, which aren't published. The Traefik override also joins it to `traefik-net` for HTTP routing, and it can join the MQTT broker's network for the HA push ([14 Deployment](14-deployment.md#install-with-docker-compose)).
- Phones reach `https://outside.<internal domain>` on home Wi-Fi or over VPN. When the server can't be reached, the tracker keeps queueing. It trusts user-installed CAs; certificate pinning (TOFU) for self-signed endpoints is designed but not built yet. See [05 Auth & permissions](05-auth-and-permissions.md#tls-private-ca-and-self-signed-endpoints).
