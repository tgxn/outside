# 13: Home Assistant

**Status: planned (step 6).** Nothing here is built yet, and none of it is in the schema: step 6 adds the integration tables, `tracks.ha_publish` and the `ha` track type ([04](04-data-model.md#planned-tables)). An earlier `ha_publish` column and the `ha` and `vehicle` types went in `0003_true_up`, since nothing used them.

There are two directions:

- **Push:** Outside → HA. HA gets the **cleaned live position** of chosen tracks as a `device_tracker`. This replaces what the OwnTracks integration does today, once you switch over.
- **Pull:** HA → Outside. HA entities with GPS (another phone through the HA companion app, a car integration) are imported as **their own tracks**, live and as backfill.

Both will be configured on the web: **Settings → Integrations** (admin). Secrets are encrypted at rest.

## MQTT is a transport, not a store

MQTT brokers deliver messages. A broker keeps at most the _last retained_ message per topic; it doesn't hold history. OwnTracks Recorder subscribes to MQTT and writes its own files (`.rec`) and LMDB. Outside does the same with Postgres. Outside uses MQTT **only** to push positions to HA, because HA's MQTT discovery is the simplest way to create and update a `device_tracker`. See [ADR 0002](adr/0002-postgis-store-redis-ephemeral-mqtt-transport.md).

## Push: MQTT discovery `device_tracker`

**Integration config** (`integrations.kind = 'mqtt'`):

- broker URL, e.g. `mqtt://mosquitto:1883`. If the broker runs in another compose project, join the `outside` container to its network ([14 Deployment](14-deployment.md#install-with-docker-compose)).
- username and password (if mosquitto has auth)
- discovery prefix (default `homeassistant`)
- base topic (default `outside`)

For each track with `ha_publish = true`:

1. **Discovery config.** Published once on enable and on every server start, retained.
   Topic `homeassistant/device_tracker/outside_<trackId>/config`:

   ```json
   {
     "name": "Pixel 8",
     "unique_id": "outside_<trackId>",
     "object_id": "outside_pixel_8",
     "json_attributes_topic": "outside/<trackId>/attributes",
     "availability_topic": "outside/status",
     "source_type": "gps",
     "icon": "mdi:cellphone-marker",
     "device": {
       "identifiers": ["outside_<trackId>"],
       "name": "Outside · Pixel 8",
       "manufacturer": "Outside",
       "model": "phone track"
     }
   }
   ```

   There's no `state_topic`. HA works out `home`, `not_home` or the zone name from the GPS attributes. **Verify** this against current HA MQTT device_tracker docs.

2. **Attributes.** Published on every **live-filter accepted** point that is newer than the last published one, retained.
   Topic `outside/<trackId>/attributes`:

   ```json
   {
     "latitude": -33.8688,
     "longitude": 151.2093,
     "gps_accuracy": 12,
     "battery_level": 81,
     "speed": 1.4,
     "bearing": 270,
     "altitude": 42,
     "activity": "walk",
     "ts": "2026-12-01T08:15:02Z",
     "source_device": "Pixel 8"
   }
   ```

3. **Availability.** `outside/status`: `online` on connect, with a last-will `offline`.

Rules:

- **Only the newest point is pushed.** A queue flush of hours-old fixes never moves HA backwards (the live filter checks ts > last live ts).
- Stationary hysteresis in the live filter ([09](09-processing.md#live-filter)) stops zone flapping from GPS jitter.
- Disabling `ha_publish` publishes an empty retained config, which removes the entity from HA.

**Switching from OwnTracks:** while both run, HA has two trackers for the phone. When Outside's tracker has proven itself, remove the phone from HA's OwnTracks integration and use `device_tracker.outside_pixel_8` in your `person` entity.

## Pull: HA entities as tracks

**Integration config** (`integrations.kind = 'home-assistant'`):

- base URL, e.g. `http://homeassistant:8123` or the internal HTTPS URL
- long-lived access token
- "verify TLS" toggle and optional CA certificate

**Mappings** (`integration_mappings`): pick entities from a list fetched from HA (`device_tracker.*` and `person.*` that have `latitude` and `longitude`), and map each to a new or existing track. Such a track's `source_type` is `ha` (added with this step), with the preset `phone-good` or `vehicle`.

### Live

The worker keeps one WebSocket open to `/api/websocket` (Node's built-in WebSocket):

1. `auth_required` → send `{ "type": "auth", "access_token": "…" }` → `auth_ok`.
2. `{ "id": 1, "type": "subscribe_entities", "entity_ids": [ … ] }`. **Verify**; alternatively use `subscribe_events` with `event_type: state_changed` and filter on our side.
3. For each change with `latitude`/`longitude` attributes, build a point:

   | Point field  | From                           |
   | ------------ | ------------------------------ |
   | `ts`         | `last_updated`                 |
   | `lat`, `lon` | `latitude`, `longitude`        |
   | `acc`        | `gps_accuracy`                 |
   | `batt`       | `battery_level`                |
   | `alt`        | `altitude`                     |
   | `spd`        | `speed` (unit per integration) |
   | `brg`        | `course`                       |

   The point goes through the same internal ingest path (validation, insert, live filter, processing debounce).

4. If the connection drops, reconnect with backoff (5 s → 5 min). After reconnecting, backfill the gap automatically from the last stored ts using REST history.
5. If the attributes don't change (HA re-sends the same state), the `(track_id, ts)` primary key or an identical position check stops duplicates.

**Loop guard:** entities that Outside itself publishes (`device_tracker.outside_*`) are excluded from the pull list.

### Backfill

`POST /integrations/:id/backfill { from, to }` runs a job that calls:

```
GET /api/history/period/<from ISO>?end_time=<to ISO>&filter_entity_id=<ids>&significant_changes_only=0
```

The history is paged by day. Each state with coordinates becomes a point. It runs as an **import** (`importer_id = ha-history`), so it shows progress, has stats and can be undone ([08](08-importers.md#home-assistant-history-ha-history-planned-with-step-6)). History only goes back as far as HA's recorder retention (10 days by default).

### Zones → places

**Import zones** fetches `zone.*` states (`latitude`, `longitude`, `radius`, `friendly_name`) and upserts them as place-detection circles: places with source `ha-zone` (`external_ids.haZone = entity_id`) and the zone's radius as `radius_m`, in the built-in Place detection collection (step 3.2). Visits then match HA zones like any other circle.
