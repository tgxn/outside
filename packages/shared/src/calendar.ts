// Calendar heatmaps (the web timeline's calendar and the phone's day sheet): month grids, and the
// level each day is coloured at, from GET /days. Pure functions; days are "YYYY-MM-DD" keys with no
// timezone, as /days gives them (the viewer's).
import type { DayCount } from "./types";

/** What a day is coloured by: distance travelled (processed tracks only) or points recorded. */
export type HeatMetric = "distance" | "points";
/** 0 is no data; 1–4 rise with the value. */
export type HeatLevel = 0 | 1 | 2 | 3 | 4;

/** "2026-12" → "2027-02" for n = 2. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return t.toISOString().slice(0, 7);
}

/**
 * A month as weeks, Monday first: `rows` rows of seven day keys, null outside the month. Six rows
 * fit every month, so a grid of them keeps its height from month to month.
 */
export function monthWeeks(month: string, rows = 6): (string | null)[][] {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y!, m! - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // days before the 1st in its week (Monday = 0)
  const len = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const out: (string | null)[][] = [];
  for (let r = 0; r < rows; r++) {
    const week: (string | null)[] = [];
    for (let c = 0; c < 7; c++) {
      const d = r * 7 + c - lead + 1;
      week.push(d >= 1 && d <= len ? `${month}-${String(d).padStart(2, "0")}` : null);
    }
    out.push(week);
  }
  return out;
}

/** The value a day is coloured by. */
export const dayValue = (d: DayCount, metric: HeatMetric): number =>
  metric === "points" ? d.count : (d.distanceM ?? 0);

/**
 * Thresholds between levels 1–2, 2–3 and 3–4: the quartiles of the days that have a value. Quartiles
 * rather than fractions of the maximum, so one long trip doesn't leave every other day at level 1.
 */
export function heatThresholds(days: DayCount[], metric: HeatMetric): [number, number, number] {
  const vs = days
    .map((d) => dayValue(d, metric))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  if (vs.length === 0) return [0, 0, 0];
  const q = (p: number) => vs[Math.min(vs.length - 1, Math.floor(p * vs.length))]!;
  return [q(0.25), q(0.5), q(0.75)];
}

/**
 * A day's level. A day with points but no distance (a track not processed yet) is still level 1, so
 * colouring by distance never hides a day that has data.
 */
export function heatLevel(d: DayCount | undefined, metric: HeatMetric, t: [number, number, number]): HeatLevel {
  if (!d || d.count === 0) return 0;
  const v = dayValue(d, metric);
  if (v <= 0) return 1;
  return v < t[0] ? 1 : v < t[1] ? 2 : v < t[2] ? 3 : 4;
}

/** How strongly each level fills its cell (an opacity over the accent colour). */
export const HEAT_OPACITY: Record<HeatLevel, number> = { 0: 0, 1: 0.25, 2: 0.45, 3: 0.7, 4: 0.95 };
