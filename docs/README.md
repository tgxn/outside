# Outside: design documentation

## Reading order

1. [00 Vision & scope](00-vision-and-scope.md): goals, non-goals, users, **glossary**
2. [01 Architecture](01-architecture.md): components and data flows
3. [02 Tech stack](02-tech-stack.md): libraries and why they were chosen
4. [03 Repo structure & conventions](03-repo-structure-and-conventions.md)
5. [04 Data model](04-data-model.md): what is stored where (Postgres, Redis, disk, phone) and what each table holds
6. [05 Auth & permissions](05-auth-and-permissions.md)
7. [06 API](06-api.md): every endpoint, who may call it and what it does
8. [07 Mobile app](07-mobile-app.md): Android app and the `outside-tracker` native module
9. [08 Importers](08-importers.md)
10. [09 Processing](09-processing.md): per-track cleaning pipeline
11. [10 Timeline & playback](10-timeline-and-playback.md): long-range queries and playback
12. [11 Web frontend](11-web-frontend.md)
13. [12 Maps & themes](12-maps-and-themes.md)
14. [13 Home Assistant](13-home-assistant.md)
15. [14 Deployment](14-deployment.md)
16. [15 Build order](15-build-order.md): what gets built when, ideas, open questions

## Architecture decision records

| ADR                                                              | Decision                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [0000](adr/0000-template.md)                                     | Template                                                                     |
| [0001](adr/0001-monorepo-yarn-workspaces.md)                     | Monorepo with Yarn 4 workspaces                                              |
| [0002](adr/0002-postgis-store-redis-ephemeral-mqtt-transport.md) | PostGIS is the store, Redis holds temporary data, MQTT is only a transport   |
| [0003](adr/0003-drizzle-orm.md)                                  | Drizzle ORM + drizzle-kit migrations                                         |
| [0004](adr/0004-bee-queue-and-node-cron.md)                      | Bee-Queue for jobs (amended: a worker tick, no node-cron)                    |
| [0005](adr/0005-ids-and-time.md)                                 | UUIDv7 IDs and time conventions                                              |
| [0006](adr/0006-durable-raw-data-and-versions.md)                | Durable raw data, non-destructive processing, versions                       |
| [0007](adr/0007-separate-tracks-no-merging.md)                   | One track per device or source, no merging (amended by 0015)                 |
| [0008](adr/0008-pure-ts-pipeline.md)                             | Pure-TS pipeline shared by browser and worker                                |
| [0009](adr/0009-day-summaries-lod.md)                            | Per-day LOD summaries for long ranges and playback                           |
| [0010](adr/0010-android-expo-native-tracker.md)                  | Android-only Expo app with our own Kotlin tracker, built with EAS only       |
| [0011](adr/0011-maplibre-osm-themes.md)                          | MapLibre + OSM + shared themes                                               |
| [0012](adr/0012-offline-sync-lww.md)                             | Offline-first, last-write-wins sync for user content                         |
| [0013](adr/0013-validation-at-edges.md)                          | Runtime validation only at the edges                                         |
| [0014](adr/0014-maps-as-collections.md)                          | Superseded by 0018: maps were collections of references to library content   |
| [0015](adr/0015-import-source-grouping.md)                       | Imports may group sources that hand off into one track (amends 0007)         |
| [0016](adr/0016-tracks-hold-points.md)                           | A track holds points; imports don't create tracks without them (amends 0015) |
| [0017](adr/0017-timelines-on-the-personal-map.md)                | Superseded by 0018: timelines belonged to the personal map                   |
| [0018](adr/0018-tracks-and-collections.md)                       | Tracks and collections on one main map (supersedes 0014 and 0017)            |
| [0019](adr/0019-tag-driven-releases.md)                          | Releases: a GHCR image and an EAS-signed APK (amended: run by hand)          |
| [0020](adr/0020-track-export-format.md)                          | Moving a track between servers: one JSON file, read back by an importer      |
| [0021](adr/0021-fresh-start.md)                                  | A fresh start in 0.4: one baseline migration, collections named as such      |
| [0022](adr/0022-fixes-readings-and-health.md)                    | Fixes, phone readings and health records are three stores                    |
| [0023](adr/0023-read-only-shares.md)                             | Shares are read-only, and each shows what its owner chose                    |

## Conventions used in these docs

- Field names in `code` match the database column or the JSON property exactly.
- "Phase" is not used. Build sequencing lives only in [15 Build order](15-build-order.md).
- Details marked **verify** need checking against real data or current library docs during implementation. They're usually third-party export formats.
