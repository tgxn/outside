# 10: Timeline, range views & playback

Goal: pick a day, a month, a year (e.g. 2019), a set of months (Nov, Dec, Jan) or several years, and see it **quickly**. Then play it back.

**Status (step 5, partly built):** the day summaries, `GET /days` and `GET /lines`, the web's timeline bar (histogram, range brush, presets, stepping by the selection's unit) and drawing ranges on the map are built, and so is a month calendar heatmap on the web and the phone (the phone's with a histogram by week). Playback, the day timeline view, multi-month selections, colouring by time and the `/lines` cache are planned, as is the rest of this on the phone. Sections below say which.

## Why precomputed day summaries

A busy phone track holds 2,000–17,000 raw points a day. A year is millions of points: far too many to query, send or draw. Instead, processing writes **one row per track per local day** (`track_days`) holding the day's processed line at full detail, with time stored as the M value of every vertex ([ADR 0009](adr/0009-day-summaries-lod.md)). Only points within about 1 m of a straight stretch are left out, and a stay is already one point, so a day keeps every turn while sending far fewer vertices than raw points.

Until 2026-12-29 each day also had two coarser lines (about 30 m and 200 m), used past a week and past 120 days. They turned curves into chords (a highway loop ramp became a few straight lines across it), so every range now gets the full line.

A query then reads about 31 rows for a month, 365 for a year, and a few thousand for multi-year. All of them come from the `(track_id, version_id, day)` primary key.

**Performance budget** (one track). The figures for a year and more were set for the coarse lines and are to be measured again at full detail, on the web and the phone. If multi-year ranges are too slow on the phone, a lighter line for those views is the follow-up to decide on.

| Range                 | Response size | Server time | First render           |
| --------------------- | ------------- | ----------- | ---------------------- |
| A day                 | ~20–60 KB     | < 50 ms     | < 200 ms               |
| A year                | to measure    | < 1 s       | < 2 s                  |
| 10 years, multi-track | to measure    | —           | progressively per year |

## Range selection (time picker; partly built)

A shared component on web (Mantine dates) and mobile:

- **Modes:** Day · Week · Month · Year · Custom range · **Months** (multi-select, any months, not necessarily contiguous).
- **Calendar heatmap** (built): a month at a time, one cell per day coloured by distance or point count (a toggle, remembered), from `GET /days`. Four levels split at the quartiles of the year's days with data, so one long trip doesn't flatten the rest; a day with points but no distance (a track not processed yet) still shows at the lowest level. Clicking a day selects it. On the web it opens from the timeline bar's **Calendar** button; on the phone it's in the day sheet (below). Helpers in `@outside/shared` (`calendar.ts`).
- **Histogram:** distance per day/week/month (bucket size adapts to the span); stacked by mode (walk/vehicle/…) is planned, from the active version's trips (`segments`).
- **Quick picks:** Today, Yesterday, This month, Last 12 months, the same month last year, and "On this day" (this date in every year).
- The selection is kept in the URL on web, so it can be bookmarked and shared: `?day=2024-03-01`, or `?from=2024-03-01&to=2024-03-31` (built); `?months=2024-11,2024-12,2025-01` comes with multi-month selections.
- Built so far: the timeline bar's histogram (points per day, stacked per track), the range brush, Day · Week · Month · Year · All presets, and stepping that keeps the unit (a calendar month steps a month). The range helpers are shared by the web and the phone (`@outside/shared`, `ranges.ts`). The calendar heatmap is built too (above). The mode-stacked histogram, Months mode and the quick picks are planned.
- **On the phone** (built): the map's bottom sheet holds the selection ("Today", a date, "3 Dec – 9 Dec 2026" over "7 days", "December 2026", "2026") with arrows that step by its unit and jump to the previous/next one with data, as on the web. It drags up (or opens from its handle or the title) into Day · Week · Month · Year presets (ending on the selection's last day), the calendar heatmap and the year's histogram by week, stacked per track for points; tapping a week shows its month, tapping a day shows it on the map and closes the sheet, and long-pressing a day then tapping another shows the days between them (the days shown are outlined). Up to three days load points; longer spans load `/lines` a calendar year at a time, like the web. The year's `/days` is fetched when the sheet first opens.

## Rendering ranges

1. `GET /days` (cheap) draws the calendar and histogram, and tells the client which days have data.
2. `GET /lines` returns per-day parts as `[lon, lat, t]` arrays. The client builds one GeoJSON `MultiLineString` per track per day and renders it with a MapLibre `line` layer.
3. **Colouring options:**
   - **Track colour** (default).
   - **Time gradient** (planned): colour by date across the whole range (old → new), done with `line-gradient` per day. Useful for multi-year views.
   - **Speed** and **elevation** (built, [11](11-web-frontend.md)).
   - **Mode:** colouring by Google's visits and trips was removed on 2026-12-29 with the rest of their display. It may come back from processing's own trips.
4. **Viewport:** `bbox` filters days by `track_days.bbox && envelope`, so zooming in on a city in a multi-year view fetches only the days that passed through it.
5. **Single day:** switches to `GET /points` (processed, full resolution) and `GET /segments`, adds stay markers and the day timeline panel.
6. **Large ranges load progressively:** per calendar year in parallel, rendering as each arrives.

The server builds `/lines` responses by reading `line` as EWKB (which keeps M), decoding it with `lib/ewkb.ts` and rounding coordinates to 6 decimals (~0.1 m). Planned: caching responses in Redis under a key that includes the version IDs, so a re-processed track automatically gets fresh data.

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
- **Activities:** when playing a day that has an `activity`, its name and stats appear in the panel. Later, live metric gauges (HR, cadence) can play from your health data.

## Day timeline view (planned: `/timeline/:date`, and the mobile day sheet)

A vertical list for one day, interleaving:

- **Stays:** place name (or "Unknown place" with an **Add place** action), arrival and departure times, duration.
- **Trips:** mode icon, distance, duration, from → to.
- **Activities:** sport, name, stats.
- **Notes** taken that day.

Selecting an item zooms the map to it and sets the playback position. The day's tracks can be toggled per track. Arrow keys move to the previous or next day that has data, using `/days`.
