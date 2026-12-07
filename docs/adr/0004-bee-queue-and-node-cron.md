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
