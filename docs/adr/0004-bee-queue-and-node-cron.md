# ADR 0004: Bee-Queue for jobs, node-cron for schedules

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Background work includes imports (long, with progress, cancellable), per-track processing (debounced incremental runs and full re-runs) and HA backfill. A few things run on a schedule: the daily pipeline-version re-run and version pruning. Redis is already in the stack. You asked for Bee-Queue rather than BullMQ.

## Decision

- **Bee-Queue** with three queues: `import`, `process`, `ha`.
  - Debounced processing uses **delayed jobs** (`activateDelayedJobs: true`) with **custom job IDs** (`setId('inc:<trackId>')`), so repeated triggers collapse into one job. **Verify** Bee-Queue's exact behaviour when an ID already exists while building. If it differs, add a Redis `SET NX` guard next to `proc:pending:{trackId}`.
  - Progress uses `job.reportProgress()`, relayed to SSE.
  - Retries use `.retries(n).backoff('exponential', ms)`.
  - Cancellation: the job checks an `AbortSignal` driven by a Redis key (`job:cancel:{id}`), because Bee-Queue has no built-in cancel for running jobs.
- **node-cron** inside the worker process for schedules. Bee-Queue has no repeating jobs.

## Alternatives considered

- **BullMQ:** more features (repeatable jobs, flows, priorities, built-in deduplication) and more actively maintained. It's the fallback if Bee-Queue becomes limiting.
- **pg-boss (Postgres-backed):** would remove Redis from the job path, but you prefer Redis.

## Consequences

- Simple and fast. Fewer moving parts than BullMQ.
- Bee-Queue opens its own node-redis v3 connection. That's harmless, but there are two Redis client libraries in the server.
- Watch Bee-Queue's maintenance status. The queue code is isolated in `jobs/queues.ts`, so a switch to BullMQ stays local.

## Amendment (2026-12-08, as built)

Bee-Queue stayed; node-cron, delayed jobs and the `ha` queue didn't happen:

- **Two queues:** `import` (analyse, run and undo, one at a time; a job cut short by a restart is retried, and imports whose job was lost are resumed when the worker starts) and `process` (full re-runs, one per track, job id `full:<trackId>`, so repeated requests collapse). `ha` comes with step 6.
- **Incremental processing has no job:** live ingest records the track's earliest new point in a Redis hash (`summary:dirty`) and the worker runs those tracks on a 30 s `setInterval` tick. One run per track at a time holds `proc:lock:{trackId}`; full re-run requests bump `proc:full:{trackId}`, and a run that sees it change goes round again.
- **No schedules:** pipeline upgrades are picked up when the worker starts (tracks processed by an older `PIPELINE_VERSION` get a full run), and versions are pruned after each full run. So there's no node-cron dependency.
- Cancellation works as decided: `job:cancel:{importId}`, checked every second; a cancelled run removes what it wrote.
