# ADR 0002: PostGIS is the store, Redis holds temporary data, MQTT is only a transport

- **Status:** accepted
- **Date:** 2026-12-01

## Context

The original idea was Redis-backed everything, including users. Location history grows without limit: Google history plus years of logging can reach tens of millions of points. Queries are spatial (viewport, near a place, H3 aggregation) and temporal (months and years). We also asked whether MQTT, which OwnTracks uses, could serve as the store.

## Decision

- **Postgres + PostGIS is the system of record** for all durable data: users, tracks, devices, points, processed versions, day summaries, collections, places, notes, imports. Users moved here from Redis so they can have foreign keys to tracks and devices.
- **Redis holds only temporary or rebuildable data:** web sessions, pairing codes, Bee-Queue jobs, live positions and pub/sub, tracks waiting for processing, login throttling (a query cache is planned). Losing Redis loses no history.
- **MQTT is a transport only.** It's used to push positions to Home Assistant through MQTT discovery. A broker keeps at most the last retained message per topic, so it isn't a history store. OwnTracks Recorder itself persists to files and LMDB, not to MQTT.

## Alternatives considered

- **Redis only:** all points would live in RAM (roughly 0.5–0.75 GB per 5 M points even with compact encoding), with no spatial query engine beyond GEO sets, and every aggregate would need custom code.
- **MQTT as the store:** not possible. Retained messages hold one value per topic.
- **TimescaleDB:** helpful at much larger scale. Plain Postgres with good primary keys and per-day summaries is enough for a household.

## Consequences

- Three services to run (app, Postgres, Redis). That's acceptable, and backups are handled at the server level.
- PostGIS gives GiST indexes, `ST_*` functions, geometry with M, and `ST_AsMVT` if vector tiles are ever needed.
- Redis can be flushed at any time. Sessions log out and queued jobs need re-queueing (processing debounce is self-healing on the next ingest; imports can be re-run).
