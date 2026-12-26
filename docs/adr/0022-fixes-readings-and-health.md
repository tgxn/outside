# ADR 0022: Fixes, phone readings and health records are three stores

- **Status:** accepted
- **Date:** 2026-12-26

## Context

What Outside knew about a moment was kept three ways: typed columns on `points` (speed, battery, network), a loose `points.metrics` jsonb (heart rate, cadence, power, temperature) and `points.extra`. More is coming: air pressure and other phone sensors, and steps and heart rate from Health Connect. That data doesn't fit on a location fix:

- The phone has a pressure or battery level while it's still, when it records no fixes at all.
- Health data is about a person, not a track. It arrives hours late, gets edited afterwards, runs all day, and the same record would reach two phones of one person.
- Sharing a track must be able to show some of this and not the rest.

## Decision

Three stores, by what the data is about:

| Store             | Holds                                                                                                                 | Belongs to | On a shared track                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------- |
| `points`          | The fix: position, time, speed, altitude, heading, accuracy, source, activity; `extra` for a source's leftovers       | Track      | Speed, altitude, heading always; rest opt-in |
| `device_readings` | The phone or watch at a moment: battery, charging, network, air pressure, temperature, later sensors, as `data` jsonb | Track      | Opt-in, per item                             |
| `health_records`  | Steps, heart rate, cadence, power                                                                                     | A user     | Never                                        |

(The opt-in choices themselves are a separate change; until then a viewer sees a track's fixes and readings whole, as before.)

- **A registry names every attribute:** `METRICS` in `packages/shared/src/metrics.ts` gives each key its label, unit, store and whether it may be shared. A new phone sensor is an entry there and no migration. A key it doesn't know is kept and shown by its key, and is never shared.
- **A reading taken with a fix has the fix's time,** so the two join exactly; one taken while still stands alone. Its key is `(track_id, ts)`. A second write for a moment adds the keys it lacks and never changes one that's there, so re-sending is harmless and the pressure can arrive after its fix.
- **A health record is one row, as Health Connect models it:** a span with either one value (steps) or a series of offsets and values (heart rate), unique by `(user_id, metric, source, external_id)`. A repeat does nothing; a record with a newer `modified_at` replaces the stored one.
- **The fix's wire format is unchanged.** `POST /ingest/points` still takes `batt`, `chg`, `net` and `metrics`; the server writes them to `device_readings`. Phones with a queue of older fixes keep working.
- **A workout's heart rate, cadence and power go to the importing user** as one series per metric under the workout's own ID, including those recorded without a position (dropped before). Its points, temperature and distance stay on the track.

## Alternatives considered

- **More columns on `points`:** a migration per sensor, mostly NULLs on a table of millions of rows, and nowhere to put a reading without a fix.
- **One tall table, a row per metric and moment:** the most uniform, but a second of battery, charging, network and pressure becomes four rows, and all-day heart rate a row per sample, each with its own key and index entry.
- **Health data on the track, like readings:** it would be stored twice for a person with two phones, be deleted with a track, and need care to keep out of every share.
- **One jsonb for everything, on the fix:** can't hold readings between fixes, and rewriting a raw row whenever late data arrives breaks "raw points are never modified".

## Consequences

- Migration `0003_move_metrics` moves what was on `points`. Values inside a workout become a series under the workout's ID, which is what importing its file again uses, so a re-import finds them; values outside any workout are kept by UTC day (`track:<id>:<day>`).
- Reading a fix's battery takes a join on `(track_id, ts)`, both primary keys.
- Undoing an import removes its readings and health records. A value an import added to a reading that already existed stays.
- Health data has its own page and API ([06](../06-api.md#health-data)), for the signed-in user only; admins get no view of anyone else's. Deleting a track leaves it.
- A track export carries the readings, and the health records its workouts brought ([ADR 0020](0020-track-export-format.md)).
