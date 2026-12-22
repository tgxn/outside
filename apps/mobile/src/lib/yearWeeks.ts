// The day sheet's histogram (src/dayCalendar.tsx): a year's days in weekly bars, Monday first.
import { type DayCount, dayValue, type HeatMetric } from "@outside/shared";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

export interface WeekBar {
  /** The week's Monday, "YYYY-MM-DD" (the first may fall in the year before). */
  start: string;
  total: number;
  /** The total split per track (points only: /days gives distance per day, not per track). "" is unsplit. */
  parts: [track: string, value: number][];
}

/** The weeks from the one holding 1 January to the one holding 31 December, with the days summed in. */
export function yearWeeks(year: number, days: DayCount[], metric: HeatMetric): WeekBar[] {
  const jan1 = Date.UTC(year, 0, 1);
  const first = jan1 - ((new Date(jan1).getUTCDay() + 6) % 7) * DAY_MS;
  const n = Math.floor((Date.UTC(year, 11, 31) - first) / WEEK_MS) + 1;
  const sums = Array.from({ length: n }, () => new Map<string, number>());
  for (const d of days) {
    const i = Math.floor((Date.parse(`${d.day}T00:00:00Z`) - first) / WEEK_MS);
    const week = sums[i];
    if (!week) continue;
    const split = metric === "points" && d.byTrack ? Object.entries(d.byTrack) : [["", dayValue(d, metric)] as const];
    for (const [t, v] of split) if (v > 0) week.set(t, (week.get(t) ?? 0) + v);
  }
  return sums.map((m, i) => ({
    start: new Date(first + i * WEEK_MS).toISOString().slice(0, 10),
    total: [...m.values()].reduce((a, v) => a + v, 0),
    parts: [...m.entries()],
  }));
}
