# ADR 0006: Durable raw data, non-destructive processing, versions and overrides

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Location data is noisy: spikes, drift, jitter while stationary. We want cleaned tracks shown by default, and we want to tune cleaning per track and re-run it. We also never want to lose the original data. Strict immutability isn't required, though: you may choose to delete data deliberately.

## Decision

- **Raw `points` are the durable source of truth.** Processing never updates or deletes them.
- **Processing output is versioned.** Each run writes `processed_points`, `point_flags`, pipeline `segments` and `track_days` (and later `cell_months`, step 7) under a `track_versions` row. Exactly one version per track is active. Full re-runs build a new version and switch to it in one step. The previous N versions are kept for instant rollback.
- **Manual corrections are overrides** (`track_overrides`: exclude or include a time range). They're applied by the pipeline, and deleting one restores the original behaviour.
- **Deleting raw data is explicit and deliberate:** deleting a range on a track (`DELETE /tracks/:id/points?…&confirm=1`, planned with the step 4 leftovers), undoing an import, or deleting the track. Each needs confirmation in the UI.

## Alternatives considered

- **Cleaning in place** (updating or deleting raw points): simple, but tuning would destroy the data it needs to tune against.
- **A strictly append-only raw store:** you explicitly don't need that. Deliberate deletion is fine.
- **Storing only flags and computing everything on read:** too slow for multi-year range views.

## Consequences

- Storage roughly doubles (raw + processed), plus small day summaries. That's fine at household scale.
- Every query must pick a version, by default the active one. The API does this, and the query cache keys on version IDs.
- Any processing mistake can be fixed by re-running.
