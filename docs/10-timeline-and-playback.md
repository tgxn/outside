# 10: Timeline, range views & playback

Goal: pick a day, a month, a year (e.g. 2019), a set of months (Nov, Dec, Jan) or several years, and see it **quickly**. Then play it back.

**Status (step 5, partly built):** the day summaries, `GET /days` and `GET /lines`, the web's timeline bar (histogram, range brush, presets, stepping by the selection's unit) and drawing ranges on the map are built. Playback, the day timeline view, multi-month selections, the calendar strip, colouring by time, the `/lines` cache and the LOD bump for a tight viewport are planned, as is all of this on the phone. Sections below say which.

## Why precomputed day summaries

A busy phone track holds 2,000–17,000 raw points a day. A year is millions of points: far too many to query, send or draw. Instead, processing writes **one row per track per local day** (`track_days`) holding the day's processed line at three levels of detail, with time stored as the M value of every vertex ([ADR 0009](adr/0009-day-summaries-lod.md)).

| LOD   | Tolerance | Typical vertices/day | Used for             |
| ----- | --------- | -------------------- | -------------------- |
| `hi`  | ~5 m      | 300–1,500            | ≤ 1 week, close zoom |
| `mid` | ~30 m     | 80–300               | ≤ 120 days           |
| `lo`  | ~200 m    | 10–80                | Years, overview      |

A query then reads about 31 rows for a month, 365 for a year, and a few thousand for multi-year. All of them come from the `(track_id, version_id, day)` primary key.

**Performance budget** (one track, measured once built):

| Range                        | Response size | Server time | First render           |
| ---------------------------- | ------------- | ----------- | ---------------------- |
| A day (`hi`)                 | ~20–60 KB     | < 50 ms     | < 200 ms               |
| A year (`lo`)                | ~1 MB         | < 300 ms    | < 1 s                  |
| 10 years (`lo`), multi-track | a few MB      | —           | progressively per year |

## Range selection (time picker; partly built)

A shared component on web (Mantine dates) and mobile:

- **Modes:** Day · Week · Month · Year · Custom range · **Months** (multi-select, any months, not necessarily contiguous).
- **Calendar heat strip:** one cell per day coloured by distance or point count, from `GET /days`. Clicking a day jumps to Day mode.
- **Histogram:** distance per day/week/month (bucket size adapts to the span), stacked by mode (walk/vehicle/…) from `track_days.modes`.
- **Quick picks:** Today, Yesterday, This month, Last 12 months, the same month last year, and "On this day" (this date in every year).
- The selection is kept in the URL on web, so it can be bookmarked and shared: `?day=2024-03-01`, or `?from=2024-03-01&to=2024-03-31` (built); `?months=2024-11,2024-12,2025-01` comes with multi-month selections.
- Built so far: the timeline bar's histogram (points per day, stacked per track), the range brush, Day · Week · Month · Year · All presets, and stepping that keeps the unit (a calendar month steps a month). The calendar strip, the mode-stacked histogram, Months mode and the quick picks are planned.

## Rendering ranges

1. `GET /days` (cheap) draws the calendar and histogram, and tells the client which days have data.
2. `GET /lines?lod=auto` returns per-day parts as `[lon, lat, t]` arrays. The client builds one GeoJSON `MultiLineString` per track per day and renders it with a MapLibre `line` layer.
3. **Colouring options:**
   - **Track colour** (default).
   - **Time gradient** (planned): colour by date across the whole range (old → new), done with `line-gradient` per day. Useful for multi-year views.
   - **Mode** (built as **Activity**): colour by the visits and trips' modes, from `/segments`, offered when the span is ≤ 31 days. **Speed** and **elevation** colouring are built too ([11](11-web-frontend.md)).
4. **Viewport:** `bbox` filters days by `track_days.bbox && envelope`, so zooming in on a city in a multi-year view fetches only the days that passed through it. (Planned: a tight viewport raising the LOD one level.)
5. **Single day:** switches to `GET /points` (processed, full resolution) and `GET /segments`, adds stay markers and the day timeline panel.
6. **Large ranges load progressively:** per calendar year in parallel, rendering as each arrives.

The server builds `/lines` responses by reading `line_<lod>` as EWKB (which keeps M), decoding it with `lib/ewkb.ts` and rounding coordinates to 6 decimals (~0.1 m) at `hi`, 5 (~1 m) otherwise. Planned: caching responses in Redis under a key that includes the version IDs, so a re-processed track automatically gets fresh data.

## Playback (planned)

Playback runs entirely in the client from the `/lines` data already loaded, so it works offline on mobile from `lines_cache`.

- **Controls:** play/pause, speed (1×, 10×, 60×, 600×, 3,600×, 10,000×), a scrubber covering the range, step to the previous or next stay, and **skip gaps** (on by default: jumps over spans with no data or stationary time).
- **Per visible track:**
  - a marker at the interpolated position;
  - a fading **trail** (the last N minutes of the track, drawn brighter);
  - a heading arrow from the bearing between the vertices either side.
- **Interpolation:** a `playback` module in `@outside/pipeline` binary-searches the vertex pair around `t` and interpolates linearly. Across gaps between parts, the marker hides or jumps.
- **Follow camera** (optional) eases the map to keep the selected track's marker in view.
- **Side panel:**
  - current time, in the owner's timezone;
  - current speed and mode;
  - the current stay ("At Home since 18:42") or trip ("Driving · 23 km");
  - the place name when the stay is matched.
- **Multi-day and multi-year:** with skip gaps, playback steps through days; a date badge shows the current day. At 10,000×, a typical year plays in about an hour of movement time.
- **Activities:** when playing a day that has an `activity`, its name and stats appear in the panel. Later, live metric gauges (HR, cadence) can play from `points.metrics`.

## Day timeline view (planned: `/timeline/:date`, and the mobile day sheet)

A vertical list for one day, interleaving:

- **Stays:** place name (or "Unknown place" with an **Add place** action), arrival and departure times, duration.
- **Trips:** mode icon, distance, duration, from → to.
- **Activities:** sport, name, stats.
- **Notes** taken that day.

Selecting an item zooms the map to it and sets the playback position. The day's tracks can be toggled per track. Arrow keys move to the previous or next day that has data, using `/days`.
