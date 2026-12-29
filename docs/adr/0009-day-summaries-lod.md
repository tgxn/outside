# ADR 0009: Per-day LOD summaries for long ranges and playback

- **Status:** accepted (amended 2026-12-29: one line per day at full detail)
- **Date:** 2026-12-01

## Context

We need to view a month, a year (2019), several separate months (Nov–Jan) or several years quickly, and to play them back. A year of raw points is millions of rows, too many to query or render on demand.

## Decision

- During processing, write **one `track_days` row per track per local day**, holding the processed line at three levels of detail: `line_hi`, `line_mid`, `line_lo` (~5 / 30 / 200 m Douglas–Peucker). Each is stored as `geometry(MultiLineStringM, 4326)` with **M = epoch ms**. Lines are split into parts at data gaps.
- Store per-day stats (`point_count`, `distance_m`, `moving_s`, `modes`, `bbox`) on the same row for calendars and histograms.
- `/lines` picks the LOD from the time span (with `bbox` refinement). It reads geometry as EWKB, which keeps M (GeoJSON output would drop it), decodes it in `lib/ewkb.ts` to `[lon, lat, t]` arrays. (Caching the response in Redis keyed by version IDs is planned with step 5.)
- **Playback** interpolates positions client-side from the M values. There's no extra endpoint.
- **Heatmap and fog** use `cell_months`, monthly H3 aggregates (res 7 and 9), rather than lines.

## Alternatives considered

- **Vector tiles (`ST_AsMVT`) over raw or processed points:** great for density, but they lose per-vertex time, which playback needs. Tiles also complicate multi-range (non-contiguous months) queries. They remain an option for future heavy views.
- **Computing simplification on the fly:** too slow for multi-year ranges.
- **Storing lines as JSON:** simpler to serialise, but loses PostGIS spatial operations (bbox filtering, length).

## Consequences

- Processing must keep `track_days` up to date. Incremental runs rebuild only the days they touch.
- A year of one track at `lo` is roughly 1 MB, and loading is a primary-key range scan.
- Changing the owner's timezone requires rebuilding `track_days`: changing it queues a full re-run of each of their tracks.

## Amendment (2026-12-29): one line per day, at full detail

The three levels of detail are gone. Each day keeps one line, `line`, simplified only within about 1 m (`LINE_TOLERANCE` in `modules/summaries/service.ts`), which drops points on a straight stretch and the repeats of a stay but keeps every turn. `/lines` takes no `lod` and serves it for every span. `moving_s` and `modes` went with them: nothing read them. Migration `0003_true_up` renamed `line_hi` to `line` and dropped the rest.

- **Why:** the 30 m and 200 m lines, used past 7 and 120 days whatever the zoom, turned curves into chords. A highway loop ramp became a few straight lines across the loop, and short loops disappeared. Spans of more than three days are drawn from day lines on both the web and the phone, so a week already looked worse than a day.
- **Cost:** long ranges send and draw more vertices. The performance budget in [10](../10-timeline-and-playback.md#why-precomputed-day-summaries) is to be measured again. If the phone can't cope with multi-year ranges, a lighter line for those views is the follow-up.
