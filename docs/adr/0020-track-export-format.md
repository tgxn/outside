# ADR 0020: Moving a track between servers: one JSON file, read back by an importer

- **Status:** accepted
- **Date:** 2026-12-07

## Context

People run more than one Outside server (a test server and a real one, or a move to new hardware), and need to take a track from one to another without losing anything. The track's raw points are the durable record ([ADR 0006](0006-durable-raw-data-and-versions.md)); its imported visits, trips and workouts, its processing settings and its manual corrections are work that can't be rebuilt. Processed output can be: the receiving server re-processes the track.

Tracks can be large (the reference Google track has 1.75 M points), so neither side may hold a whole track in memory.

## Decision

- **One file per track:** `GET /tracks/:id/export` downloads `outside-track-<name>-<date>.json`, a `TrackExportFile` (`@outside/shared`). Owner only: sharing a track lets people view it, not copy all of it.
- **The file holds** a header (`format: "outside-track"`, `version: 1`, `exportedAt`, `generator`), then `track` (name, type, colour, icon, origin keys, processing config, cached stats), `overrides`, `activities`, `segments` (imported visits and trips, each with its visited place whole) and `points`, **in that order**, so a reader can stream it in one pass and knows the track before its data. Points are `IngestPoint`s, the shape live ingest already uses, so the importer validates them with the same `checkIngestPoint`. Absent fields are left out; `metrics` and `extra` are kept whole. _Amended by [ADR 0022](0022-fixes-readings-and-health.md):_ `health` (the records its workouts brought) and `readings` come between `segments` and `points`, which no longer carry battery, network or `metrics`; older files still import. _Amended 2026-12-29:_ `track` no longer carries `icon` or `haPublish` (both removed); older files' are ignored.
- **The server writes it from one read-only snapshot** (`REPEATABLE READ`, cursors), so the file is consistent while a phone keeps uploading, and memory stays flat. It's gzipped on the wire when the client accepts it; the browser saves plain JSON. A failure part-way aborts the download, and a truncated file doesn't parse, so a partial file can't be imported as if it were whole.
- **Import goes through the ordinary import pipeline,** as the `outside-track` importer: upload on the Imports page, review, run, undo. Each file is one source with key `outside:track:<original track id>`, so re-importing the file (or a newer export of the same track) finds the track the first import made, and points are de-duplicated as always. On the server that exported it, the key finds the original track, so restoring a file there adds only what's missing.
- **Settings follow the track only into a new one.** When the run creates the track, it takes the file's colour, processing config (normalised like `PUT /processing`), manual corrections and origin keys (where they aren't already routed to another track here). A track that already existed keeps its own; only the data is added. Undo deletes the created track, and its settings with it.
- **Unknown members are ignored and a newer `version` is refused,** so version 1 can gain fields without breaking older readers, and a breaking change bumps the version.

## Alternatives considered

- **GPX, GeoJSON or CSV:** they can't carry Outside's per-point fields (source, activity, battery, `extra`), visits with their places, workouts, overrides or processing settings. They remain worth adding as plain exports for other tools.
- **A database dump of the track's rows:** tied to the schema version on both sides, bypasses validation and import undo, and would carry server-local ids (users, imports, versions).
- **A zip of NDJSON files:** streams just as well, but a single JSON file is what people expect to download, open and read with `jq`.
- **Several tracks per file:** dropping several files on the Imports page does the same, and one file per track keeps the format and its streaming reader simple.
- **Keeping the original track's id on the new server:** clashes when a file is imported on the server it came from; an origin key gives the same "find it again" without it.

## Consequences

- Moving a track is two clicks: **Export** on the Tracks page, then drop the file on the other server's Imports page.
- `ImportSink` gained `trackSettings()`, which only a file describing a whole track uses.
- An unmapped source in a run now gets a new track of the source's suggested type (the web always sent it; API callers no longer have to).
- When points from a source that shares a track are tagged with `extra.source`, a point that already names its source keeps it, so an exported track that held several sources still says which one each point came from.
- Processed output, pipeline visits and trips, versions and day summaries aren't exported; the receiving server rebuilds them, which takes about as long as processing the track did originally.
- Device, sharing and HA settings stay with the server: the new track has no device and isn't shared.
