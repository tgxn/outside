# 09: Processing

Each track is cleaned and refined automatically in the background. The UI shows the processed **active version**. Raw `points` are never modified ([ADR 0006](adr/0006-durable-raw-data-and-versions.md)). All algorithms live in `@outside/pipeline` as pure TypeScript, so the same code runs in the worker and in the browser's processing editor ([ADR 0008](adr/0008-pure-ts-pipeline.md)).

## Per-track config

`tracks.processing`:

```json
{
  "preset": "phone-good",
  "stages": [{ "id": "stay", "enabled": true, "params": { "radiusM": 60 } }]
}
```

The stored config holds a preset plus **only what differs from it**, so improving a preset reaches every track that hasn't changed that value. Resolved, every stage has every param (the `phone-good` values):

| Stage      | Params                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sanity`   | `maxFutureS` 86400                                                                                                                                         |
| `accuracy` | `maxAccuracyM` 100, `maxAccuracyBySource` `{ cell: 1000 }`, `assumedAccuracyM` 30                                                                          |
| `spike`    | `minLegM` 200, `detourRatio` 4, `maxGapS` 600, `minSpeedMps` 5                                                                                             |
| `speed`    | `maxSpeedMps` 70, `flightGapS` 1200, `maxFlightSpeedMps` 300                                                                                               |
| `stay`     | `radiusM` 75, `minDurationS` 300, `mergeGapS` 600, `mergeDistM` 100                                                                                        |
| `segment`  | `gapSplitS` 1800, `gapSplitMinDistM` 2000                                                                                                                  |
| `mode`     | `walkMaxMps` 2.2, `runMaxMps` 4.5, `cycleMaxMps` 9, `flightMinMps` 60, `useSourceActivity` true, `minSourceConfidence` 60, `forceMode` "" (blank = detect) |
| `smooth`   | `processNoise` 1.5, `resetGapS` 120, `maxShiftM` 10                                                                                                        |

- Stage order is fixed in code. The config only enables, disables or parameterises each stage. `segment` always runs.
- Day lines and place matching aren't pipeline stages: the server does both in PostGIS from the processed points (see the end of [Stages](#stages)). H3 cells (`cell_months`) are built in step 7, where the heatmap and fog of war use them.
- **Presets** in `@outside/pipeline` (`config.ts`) give the starting values. A new track gets one by source type (phone → `phone-good`, import → `google-import`, watch → `watch`); an importer can name a better one (OwnTracks → `owntracks-import`, on-device Timeline → `google-import`):

| Preset             | For                            | Notable defaults                                                                                                                                                                                                |
| ------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phone-good`       | Modern phone (Outside tracker) | Accuracy gate 100 m                                                                                                                                                                                             |
| `phone-noisy`      | Cheap phone, older devices     | Accuracy gate 60 m, stricter spike filter (`detourRatio` 3)                                                                                                                                                     |
| `google-import`    | Google Records / Timeline      | Accuracy gate 250 m (wifi/cell common), keep `cell` up to 1500 m, `useSourceActivity` on                                                                                                                        |
| `owntracks-import` | OwnTracks history              | Like `phone-good`. Older OwnTracks often lacks `acc` (assumed 30 m)                                                                                                                                             |
| `vehicle`          | Car trackers (pick it by hand) | Stay radius 30 m, speed gate 70 m/s, mode forced to `vehicle`                                                                                                                                                   |
| `watch`            | GPX/FIT/TCX                    | Accuracy gate off (often missing), spike filter on, source activity off                                                                                                                                         |
| `none`             | Any track you want as recorded | **No filtering** (2026-12-06): accuracy, spike, speed, stay and smooth off. Every point stays where it was recorded; only `sanity` drops impossible coordinates and timestamps. Trips and modes are still found |

Every config save bumps `processing_rev` and queues a full re-run.

## Stages

Input: raw points for the window (with padding), ordered by `ts`, with overrides applied first.

- `exclude` ranges → those points are flagged `override_excluded` and dropped.
- `include` ranges → points are kept whatever the gates say.

Each stage takes `(points, ctx) → { points, flags, segments? }`.

1. **`sanity`**
   - Drops non-finite values, out-of-range coordinates, `(0, 0)`, and timestamps more than 24 h ahead of `received_at`.
   - Flags `invalid_coord` / `bad_ts`.
2. **`accuracy`**
   - Drops points with `accuracy > maxAccuracyM`. A per-source override is allowed.
   - Points without accuracy get `assumedAccuracyM` (preset).
   - Flag `low_accuracy`.
3. **`spike`** (out-and-back GPS glitches)
   - For kept neighbours A, B, C within `maxGapS`: B is a spike when `d(A,B) > minLegM`, `d(B,C) > minLegM`, the faster leg is at least `minSpeedMps`, and `d(A,B) + d(B,C) > detourRatio × max(d(A,C), accA + accC)`. The speed condition keeps slow real excursions (a walk to the shop and back between sparse fixes).
   - Two-point excursions (B1 and B2 close together, far from A and C) are tested the same way. Repeats until stable.
   - Flag `spike`.
4. **`speed`**
   - Implied speed from the last kept point > `maxSpeedMps` → flag `impossible_speed`: a GPS jump (standing still, a fix lands hundreds of metres away seconds later). The exceptions:
     - **Steady fast travel** (pipeline 3, 2026-12-22): up to `maxFlightSpeedMps`, a point is kept when the next fix carries on from it the same way (no detour of more than 1.2×, further on, faster than `maxSpeedMps` / 2), or when it carries on straight from a run already let through (the last fix before slowing down). A tracked flight or fast train is kept fix by fix; a jitter jump isn't followed the same way. Pipeline 2 dropped every fix of a tracked flight unless `maxSpeedMps` was raised.
     - After a time gap > `flightGapS` at a speed < `maxFlightSpeedMps`, the point is kept and flagged `gap_jump` (info only). This covers flights without fixes and long offline gaps.
     - A jump the next two points confirm is kept and flagged `gap_jump` (`confirmed`).
   - A jump is accepted when the next 2 points agree with the new location. This handles the first fix after a teleport-like gap.
5. **`stay`**
   - Stay-point detection (Li et al. 2008). From an anchor point, extend while within `radiusM`. If the duration is ≥ `minDurationS`, it's a stay.
   - The centroid is the accuracy-weighted median.
   - Stays within `mergeDistM` separated by less than `mergeGapS` are merged, but only when no point between them went further than `mergeDistM` from the merged centre (pipeline 4, 2026-12-29). GPS drift that splits one visit in two still merges. A quick walk round the block between two visits home stays a trip; pipeline 3 folded it into one long visit.
   - Points inside a stay are kept and marked `state=stationary`, with the stay's centroid as their processed position. On the processed line a stay is a single vertex, which removes the stationary "scribble".
   - Emits `segments(kind=stay)`.
6. **`segment`**
   - Moves are the spans between stays. A move is split where there's a data gap > `gapSplitS` _and_ distance > `gapSplitMinDistM`. The gap is marked so lines don't draw straight across it.
   - The apps draw lines by the same idea: the point view on the web and the phone breaks a line only where fixes are over 15 minutes _and_ over 500 m apart (`isLineBreak` in `@outside/shared`). A long gap that picks up where it left off (standing still, when the phone records little and the filters drop the jitter) stays one line; the day lines of long ranges break at the segment stage's gap.
   - Emits `segments(kind=move)`.
7. **`mode`**
   - Computes time-weighted speed percentiles (p50, p85, max) and the average speed of each move. Speeds are the device's **reported** speed when at least 70% of the move's fixes have one (Doppler, far less noisy than positions); otherwise speeds over windows of at least **15 s**, so GPS jitter between fixes a few seconds apart averages out (pipeline 2, 2026-12-05).
   - **Heuristic** (in order; the median decides walk/run/cycle, the 85th percentile catches vehicles, which spend part of a trip stopped):

     | Condition                                                                        | Mode      |
     | -------------------------------------------------------------------------------- | --------- |
     | p50 ≥ flightMin, or a jump > 100 km _inside_ the move with average ≥ flightMin/2 | `flight`  |
     | p85 > cycleMax                                                                   | `vehicle` |
     | p50 > runMax                                                                     | `cycle`   |
     | p50 > walkMax: p85 ≤ 1.25 × runMax                                               | `run`     |
     | p50 > walkMax: otherwise                                                         | `cycle`   |
     | p85 ≤ runMax                                                                     | `walk`    |
     | otherwise (slow median, fast moments): max ≤ 12 m/s                              | `cycle`   |
     | otherwise                                                                        | `vehicle` |

     The jump _into_ a move (the gap before its first fix) is ignored: it's the gap between moves, not part of one. Pipeline 1 used p85 alone and counted that jump, which labelled walks with jittery 2 s fixes as runs and short trips after a flight gap as flights; on the reference data pipeline 2 turned most of those into walks (samsung24: runs 120 → 24, cycles 177 → 68, walks 254 → 408; the main Google track: flights 56 → 4).

   - **Source activity:** if `useSourceActivity` and points carry `activity` with confidence ≥ `minSourceConfidence` (Google and later device activity recognition), and labelled time covers at least 30% of the move, a time-weighted majority vote decides. `in_train` → `train`, `in_bus` → `bus`, `still` is ignored, and so on.
   - `forceMode` (the `vehicle` preset) labels every move.
   - Sets `mode` and `mode_confidence`.
8. **`smooth`**
   - A constant-velocity Kalman filter in local ENU metres for moving points, with measurement noise from accuracy.
   - A forward Kalman pass plus a Rauch–Tung–Striebel backward pass, per axis, restarting after gaps over `resetGapS`.
   - No point moves more than `maxShiftM` (10 m) from where it was recorded (pipeline 4, 2026-12-29). A constant-velocity model cuts corners, more so where accuracy is poor, and pipeline 3 pulled tight turns and loop ramps tens of metres inward.
   - Writes smoothed positions to `processed_points` and flags `smoothed` (preview only) when a point moved more than 2 m. Raw stays untouched.

After the pipeline, the server:

- **Day lines:** builds `track_days` per local day from `processed_points` in PostGIS: one line at full detail (`ST_Simplify` at ≈ 1 m only drops points on a straight stretch and a stay's repeats), each vertex keeping its time as M. Lines break at day boundaries and where the `segment` stage would split (a gap over `gapSplitS` covering over `gapSplitMinDistM`). It also stores `bbox` and distance.
- **Places:** matches stay centroids to the owner's places (inside a polygon, or within `radius_m`) and sets `segments.place_id`. Unmatched stays will feed `GET /places/suggestions` (step 7).
- **Cells:** H3 `cell_months` come in step 7.

### Flags

| Flag                      | Stage     | Effect                      |
| ------------------------- | --------- | --------------------------- |
| `override_excluded`       | overrides | dropped                     |
| `invalid_coord`, `bad_ts` | sanity    | dropped                     |
| `low_accuracy`            | accuracy  | dropped                     |
| `spike`                   | spike     | dropped                     |
| `impossible_speed`        | speed     | dropped                     |
| `gap_jump`                | speed     | kept (info)                 |
| `smoothed`                | smooth    | position changed (raw kept) |

`point_flags.detail` holds the numbers behind each decision, for example `{ "accuracy": 412, "limit": 100 }` or `{ "dAB": 1830, "dBC": 1790, "dAC": 40 }`. The editor shows them. `smoothed` isn't stored (it would nearly double the rows); points in a stay are `processed_points.state = 'stationary'` rather than a flag.

## Versions and runs

### Incremental (normal operation)

1. Live ingest (and overrides) record the earliest new `ts` per track in the Redis hash `summary:dirty`.
2. Every 30 s the worker takes the hash and runs each track. A track with no processed version yet gets a full run instead.
3. Window = `[pendingTs − 6 h, end]`, widened back to the start of the stay or move that contains `pendingTs − 6 h`. Points before it are context for the filters only.
4. It loads raw points for the window, runs every stage, and in one transaction **replaces** the active version's `processed_points`, `point_flags` and pipeline `segments` from the window start. It then rebuilds `track_days` for every local day touched.
5. It publishes a `version` SSE event.

One run per track at a time (a Redis lock, `proc:lock:{trackId}`). The tick waits up to 15 s for a track a full run holds, then tries again next tick.

When the phone uploads data from days ago (after being offline), the window simply starts there. Nothing special is needed.

### Full re-run (config change, manual, pipeline upgrade, import)

1. Create `track_versions(status=building)` with a config snapshot.
2. Process in **30-day chunks with 6 h of context** on each side. A chunk ends at the start of the last stay or move that began inside it, and the next chunk starts there, so no segment is cut in two (a test checks chunked and single-pass runs agree).
3. On success, in one transaction: set `status=ready` and `tracks.active_version_id`, and mark the previous version `superseded`.
4. Prune versions beyond the active one plus `KEEP_VERSIONS` (default 2).
5. Points that arrived during the run are caught up by the next incremental tick.
6. `POST /tracks/:id/versions/:vid/activate` rolls back to a kept version instantly.

Requests (`requestFullRun`) bump a counter, `proc:full:{trackId}`, and queue one `process` job per track. A run that sees the counter change goes round again; a run that sees `processing_rev` change mid-way discards its version and restarts. Only the newest config matters.

### Algorithm upgrades

`@outside/pipeline` exports `PIPELINE_VERSION`. When the worker starts, it queues a full run for every track whose active version has another `pipeline_version`, or none. Deploying a new pipeline version is enough to re-process everything.

## Live filter

The full pipeline needs points from both before and after, so it can't make a decision on the newest point. The **live filter** (`liveStep` in `@outside/pipeline`, `src/live.ts`) runs on ingest using only past points. Its output goes to the live map and Home Assistant.

- **State** (the `filter` field of `live:{trackId}`): the last accepted point, plus a pending "jump candidate".
- **Accept** a new point if `acc ≤ live.maxAccuracyM` (default 50) and the implied speed ≤ the track's `maxSpeedMps`.
- **Jump confirmation:** a point that fails the speed check becomes the candidate. If the next point agrees with the candidate (within its accuracy) rather than the old position, or carries on from it the same way at up to the track's `maxFlightSpeedMps` (a flight), accept it. This handles real long gaps and flights without letting single glitches through.
- **Stationary hysteresis:** if the new point is within `max(acc, 30 m)` of the last accepted point and speed < 0.5 m/s, keep the old position and only update the timestamp. This stops HA "flapping" between zones.
- Only points newer than the current live point are considered. Old points flushed from the queue never move the live position backwards.

## Processing editor (web: track detail → Processing)

The tuning workflow:

1. Pick a **day** (or a range up to 3 days). The editor loads raw points with `GET /points?raw=1` and the active version's processed output.
2. **Left panel:** the stage list with enable toggles and parameter inputs, pre-filled from the track's config.
3. **The pipeline runs in the browser** in a Web Worker on every change (debounced 300 ms). Results show instantly; nothing is saved.
4. **Map:**
   - raw points coloured by flag (kept, low accuracy, spike, …);
   - the preview processed line;
   - the active version's line, dashed, for comparison;
   - stay circles.
5. **Charts (uPlot):** speed, accuracy and altitude over time, with flagged points marked. Hovering highlights the matching point on the map and the reverse.
6. **Point inspector:** click a point to see its raw fields, `extra`, and every flag with its `detail` numbers.
7. **Diff summary:** counts per flag, preview vs active. Segment list diff (stays, moves and modes).
8. **Overrides:** select a time range on the chart, then choose **Exclude range** / **Always include**. This creates `track_overrides`.
9. **Save:** writes the config to the track (`PUT /tracks/:id/processing`), which queues a full re-run. The versions list shows the run and lets you roll back.
10. **Export fixture:** downloads `{ rawPoints, config, overrides, expected }` for `packages/pipeline/test/fixtures/`, **anonymised**: positions are moved to a neutral origin (45° N, 10° E) in a local metric frame and times start on 2020-01-01 UTC. Distances, speeds and shapes are unchanged; real places and dates aren't in the file.

### Fixtures

Known-bad days (the "obviously not right" trips) become regression fixtures. Each fixture asserts its expected flag counts and segments (kind, mode, start, end), so algorithm changes can't silently bring old glitches back. `packages/pipeline/test/fixtures.test.ts` runs every JSON file in that folder. When a change improves a fixture on purpose, re-export it.

## As built (step 4)

- `@outside/pipeline` is pure TypeScript (no Node or DOM types; it imports only types from `@outside/shared/types`). About 150k points take under half a second.
- Server: `apps/server/src/modules/processing/` (runs, versions, overrides, routes) and `modules/summaries/` (day lines from processed points).
- Web: **Tracks → Processing** (`/tracks/:id/processing`).
- Migration `0005_track_presets` gave existing tracks the preset for their source.
