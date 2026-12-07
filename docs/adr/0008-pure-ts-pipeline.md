# ADR 0008: Pure-TS pipeline shared by browser and worker

- **Status:** accepted
- **Date:** 2026-12-01

## Context

Tuning cleaning parameters needs instant feedback: change a threshold, see which points get dropped. Round-tripping to a server job for every slider change is slow and clutters versions.

## Decision

`@outside/pipeline` is **pure TypeScript**: no Node built-ins (`fs`, `Buffer`, `crypto`), no DOM, no I/O. Its only dependency is `h3-js`. Inputs and outputs are plain arrays and objects.

- The **worker** loads points from Postgres, calls the pipeline, and writes the results.
- The **web processing editor** runs the same pipeline in a Web Worker on a day's raw points and renders the preview.
- `PIPELINE_VERSION` is bumped whenever algorithm output changes. Tracks processed with older versions are re-run in the background.

## Alternatives considered

- **Server-only processing with preview jobs:** slower feedback, and more API surface.
- **Processing in SQL/PostGIS:** hard to unit-test and to tune interactively. Stay detection and Kalman smoothing don't fit SQL well.

## Consequences

- Preview and production produce **identical** results for the same input and config.
- The package can be unit-tested with fixtures and no infrastructure.
- Heavy maths must stay efficient in JS. Typed arrays can be used internally if profiling shows a need.
