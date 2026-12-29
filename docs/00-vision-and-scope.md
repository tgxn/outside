# 00: Vision & scope

## Why

The current setup is the OwnTracks Android app sending over MQTT (mosquitto) to the OwnTracks recorder, viewed through owntracks/frontend, with Home Assistant reading the same MQTT feed. It works, but:

- The phone app only sends. Viewing history means a separate web frontend.
- There's no say over how points are cleaned. GPS glitches show up as "travels" that obviously didn't happen.
- Google location history was squeezed into the recorder's format. The semantic data (visits, activities, place names) was lost along the way.
- Nothing beyond tracks can go on the map: places, tags, notes, areas, heatmaps.

## What Outside is

A personal "life map". It records where you go, cleans the data, and lets you explore it, together with other geo data from your life.

### Goals

1. **Reliable recording.** The Android app records location reliably, gives you control over when it uploads, and **never loses a point**. Fixes are stored on the phone until the server confirms receipt.
2. **Durable raw data with a way back.** Raw points are kept exactly as received. Cleaning never touches them, so you can always return to the original.
3. **Background processing per track.** Each track has its own processing config: stages you can toggle and parameters you can tune. Processing runs automatically. The UI shows the processed result.
4. **Tuning tools.** A processing editor shows raw against processed, explains every dropped point, and re-runs on demand.
5. **Fast time navigation.** A day, a month, a year, a set of months (Nov–Jan) or several years load quickly. Playback animates movement over time.
6. **Many kinds of geo data:**
   - tracks
   - stays and trips
   - recorded activities (workouts)
   - private places and notes, kept in collections (in folders)
   - location notes
   - lines and areas (imported or drawn), in collections
   - heatmap and fog of war
7. **Pluggable imports with a UI:**
   - OwnTracks (a one-time migration)
   - Google Takeout and on-device Timeline, keeping visits and activities
   - Google Maps saved places
   - GPX, KML, GeoJSON and CSV
   - watch and fitness exports (FIT, TCX, Strava)
   - Home Assistant history
8. **Home Assistant integration.** HA gets the _cleaned_ live position. HA trackers (another phone, a car) can come in as their own tracks.
9. **Multi-user, small scale.** An admin manages users and who can upload: a second phone, a partner.
10. **Simple to run.** One app container plus Postgres and Redis, optionally behind Traefik.

### Non-goals

- **Merging tracks.** Each device or source stays a separate track. There is no "one fused track". See [ADR 0007](adr/0007-separate-tracks-no-merging.md).
- **Electron or a desktop app.** Web and Android only.
- **iOS.** Android only.
- **Migration bridges.** No live mirroring of OwnTracks MQTT. OwnTracks keeps running on its own until a one-time import.
- **Backups.** Handled at the server level by the operator.
- **Public internet exposure.** Phones reach the server over the internal network or VPN.

## Users

| Who                          | How they use Outside                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| **You (admin)**              | Main phone tracking, imports, tuning, everything                                         |
| **Your second phone**        | Another device under your user, logging to its own track                                 |
| **Partner**                  | Their own user account (`can_upload`), their own phone track, optionally shared with you |
| **Car or other HA tracker**  | Pulled from Home Assistant as a `vehicle` / `ha` track                                   |
| **Watch or fitness tracker** | Imported after the fact as a `watch` track with activities                               |

## Glossary

| Term                  | Meaning                                                                                                                                                                                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Track**             | A stream of location points from one device or source (a phone, an HA entity, a watch), or from an import's group of sources that hand off (successive Google phones, [ADR 0015](adr/0015-import-source-grouping.md)). The main unit of data. Has an owner, a colour, a processing config and an active version |
| **Collection**        | Things you keep, with no time: points (places and notes, which can be in several collections), lines and areas, with a default style and an optional **folder**. A My Maps file, a Google list and "My places" are each one ([ADR 0018](adr/0018-tracks-and-collections.md))                                    |
| **Main map**          | The one map: the tracks and collections you've switched on in this browser                                                                                                                                                                                                                                      |
| **Point**             | One raw location fix in `points`: timestamp, position, accuracy and sensor fields. Never modified by processing                                                                                                                                                                                                 |
| **Device**            | A phone registered with Outside. It **owns exactly one track**, created with it and named after it. A phone pairs to a device and gets a token. Re-pairing moves the device to a new phone and keeps the same track. Devices aren't shared; tracks are                                                          |
| **Processing config** | A track's list of pipeline **stages**, each enabled or disabled, with parameters. Starts from a **preset**                                                                                                                                                                                                      |
| **Stage**             | One step of the pipeline (accuracy gate, spike filter, stay detection, and so on). A pure function                                                                                                                                                                                                              |
| **Flag**              | A record of why a stage dropped or changed a point (`point_flags`)                                                                                                                                                                                                                                              |
| **Version**           | One processing run's output for a track (`track_versions`). Exactly one version per track is **active**; the UI shows it                                                                                                                                                                                        |
| **Override**          | A manual correction for a time range of a track: `exclude` (always drop) or `include` (never drop). Stored separately and reversible                                                                                                                                                                            |
| **Segment**           | A part of a track's timeline: a **stay** (stationary at a spot) or a **move** (a trip between stays)                                                                                                                                                                                                            |
| **Stay**              | A period spent within a small radius. It may be matched to a place                                                                                                                                                                                                                                              |
| **Trip**              | A movement segment between two stays, with a travel **mode** (walk, cycle, vehicle, flight, …)                                                                                                                                                                                                                  |
| **Activity**          | A recorded workout from a watch or fitness app (`activities`): sport, name, stats. It covers a time range on a track                                                                                                                                                                                            |
| **Reading**           | What the phone or watch said at a moment besides the position: battery, charging, network, air pressure, temperature (`device_readings`). Taken with a fix or on its own; belongs to the track                                                                                                                  |
| **Health data**       | Steps, heart rate, cadence and power (`health_records`). Belongs to a user, not a track, and is never shared ([ADR 0022](adr/0022-fixes-readings-and-health.md))                                                                                                                                                |
| **Day summary**       | A precomputed per-track, per-day row (`track_days`) holding simplified lines with timestamps at three LODs                                                                                                                                                                                                      |
| **LOD**               | Level of detail: `hi`, `mid` or `lo` simplification of a day's line                                                                                                                                                                                                                                             |
| **Cell**              | An H3 hexagon used for fog of war and heatmap aggregates (`cell_months`, step 7)                                                                                                                                                                                                                                |
| **Place**             | A named, private location (a point with a radius, or a polygon) in collections                                                                                                                                                                                                                                  |
| **Note**              | A timestamped, geo-located text note. It can be created offline on the phone                                                                                                                                                                                                                                    |
| **Folder**            | Groups collections, one level deep: "Google lists" holds one collection per saved list, "My Maps" one per My Maps file                                                                                                                                                                                          |
| **Import**            | One run of an importer over uploaded files. Every row it creates carries its `import_id`, so the import can be undone                                                                                                                                                                                           |
| **Live position**     | The latest point that passed the live filter. Shown live and pushed to Home Assistant                                                                                                                                                                                                                           |
