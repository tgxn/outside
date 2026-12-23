// Ranges of calendar days, as the web's timeline and the phone's day sheet select them. A day number counts
// days since 1970-01-01 on the calendar, with no timezone; which instants a day covers is the viewer's
// timezone's business (dayRange). Also how much detail a span loads: points for a few days, day lines beyond.
import { dayRange } from "./time";
import type { Lod } from "./types";

export const DAY_MS = 86_400_000;

/** "2024-03-01" → its day number. */
export const dayNum = (key: string): number => {
  const [y, m, d] = key.split("-").map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / DAY_MS);
};

/** Day number → "2024-03-01". */
export const dayKeyOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** The day number of a calendar date (month 0–11, like Date.UTC; overflow rolls over). */
export const dayOf = (y: number, m: number, d = 1): number => Math.round(Date.UTC(y, m, d) / DAY_MS);

const utc = (n: number) => new Date(n * DAY_MS);

/** A day number formatted as a calendar date (no timezone shift). */
export const formatDayNum = (n: number, opts: Intl.DateTimeFormatOptions): string =>
  utc(n).toLocaleDateString(undefined, { timeZone: "UTC", ...opts });

/** A range of days, both ends included. */
export interface DayRangeSel {
  from: number;
  to: number;
}

/** How many days a selection covers. */
export const selectionDays = (s: DayRangeSel): number => s.to - s.from + 1;

/** [from, to) epoch ms covering a selection's days in `timeZone`. */
export function selectionRange(s: DayRangeSel, timeZone: string): { from: number; to: number } {
  return { from: dayRange(dayKeyOf(s.from), timeZone).from, to: dayRange(dayKeyOf(s.to), timeZone).to };
}

/** "Tue, 3 Mar 2024", "March 2024", "2024", or "3 Mar 2024 – 9 Mar 2024 · 7 days". */
export function selectionLabel(s: DayRangeSel): string {
  const full: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
  if (s.from === s.to) return formatDayNum(s.from, { weekday: "short", ...full });
  const a = utc(s.from);
  const b = utc(s.to);
  const wholeMonth = a.getUTCDate() === 1 && utc(s.to + 1).getUTCDate() === 1 && s.to - s.from < 31;
  if (wholeMonth) return formatDayNum(s.from, { month: "long", year: "numeric" });
  const wholeYear = a.getUTCMonth() === 0 && a.getUTCDate() === 1 && b.getUTCMonth() === 11 && b.getUTCDate() === 31;
  if (wholeYear && a.getUTCFullYear() === b.getUTCFullYear()) return String(a.getUTCFullYear());
  return `${formatDayNum(s.from, full)} – ${formatDayNum(s.to, full)} · ${s.to - s.from + 1} days`;
}

/** What a selection is, so stepping keeps it: a calendar month steps a month, a year a year. */
export type RangeUnit = "day" | "week" | "month" | "year" | "range";

export function rangeUnit(s: DayRangeSel): RangeUnit {
  const len = s.to - s.from + 1;
  if (len === 1) return "day";
  if (len === 7) return "week";
  const a = utc(s.from);
  if (a.getUTCDate() === 1 && utc(s.to + 1).getUTCDate() === 1) {
    if (len <= 31) return "month";
    if (a.getUTCMonth() === 0 && utc(s.to + 1).getUTCMonth() === 0 && len <= 366) return "year";
  }
  return "range";
}

/** The selection of the same unit (and length, for plain ranges) that contains `day`. */
export function rangeAround(day: number, unit: RangeUnit, len: number, dir: "prev" | "next"): DayRangeSel {
  const d = utc(day);
  switch (unit) {
    case "day":
      return { from: day, to: day };
    case "month":
      return {
        from: dayOf(d.getUTCFullYear(), d.getUTCMonth()),
        to: dayOf(d.getUTCFullYear(), d.getUTCMonth() + 1) - 1,
      };
    case "year":
      return { from: dayOf(d.getUTCFullYear(), 0), to: dayOf(d.getUTCFullYear() + 1, 0) - 1 };
    default:
      // Weeks and plain ranges: end on the day going back, start on it going forward.
      return dir === "prev" ? { from: day - len + 1, to: day } : { from: day, to: day + len - 1 };
  }
}

/** The previous or next selection of the same unit. */
export function stepRange(s: DayRangeSel, dir: "prev" | "next"): DayRangeSel {
  const unit = rangeUnit(s);
  const sign = dir === "prev" ? -1 : 1;
  const a = utc(s.from);
  if (unit === "month") return rangeAround(dayOf(a.getUTCFullYear(), a.getUTCMonth() + sign), unit, 0, dir);
  if (unit === "year") return rangeAround(dayOf(a.getUTCFullYear() + sign, 0), unit, 0, dir);
  const len = s.to - s.from + 1;
  return { from: s.from + sign * len, to: s.to + sign * len };
}

/**
 * Days, weeks and plain ranges that run past today slide back to end on it, keeping their length; months
 * and years may run past it (this month is still "this month").
 */
export function clampToToday(s: DayRangeSel, today: number): DayRangeSel {
  const unit = rangeUnit(s);
  if (unit === "month" || unit === "year" || s.to <= today) return s;
  return { from: today - (s.to - s.from), to: today };
}

/** The next selection of the same unit, stopping at today (clampToToday). */
export const nextRange = (s: DayRangeSel, today: number): DayRangeSel => clampToToday(stepRange(s, "next"), today);

/** The timeline's presets, anchored on the selection's last day ("all" is everything with data). */
export function presetRange(
  kind: "day" | "week" | "month" | "year" | "all",
  sel: DayRangeSel,
  extent: DayRangeSel | null,
): DayRangeSel {
  const end = sel.to;
  switch (kind) {
    case "day":
      return { from: end, to: end };
    case "week":
      return { from: end - 6, to: end };
    case "month":
    case "year":
      return rangeAround(end, kind, 0, "prev");
    case "all":
      return extent ?? sel;
  }
}

/** Spans up to this many days load full-resolution processed points; longer ones load day lines. */
export const POINTS_MAX_DAYS = 3;

/** The detail of day lines (GET /lines) for a span of this many days. */
export const spanLod = (days: number): Lod => (days <= 7 ? "hi" : days <= 120 ? "mid" : "lo");

/** A selection cut at calendar years, as [from, to) epoch ms: day lines load a year at a time. */
export function yearChunks(s: DayRangeSel, timeZone: string): { from: number; to: number }[] {
  const fromKey = dayKeyOf(s.from);
  const toKey = dayKeyOf(s.to);
  const firstY = Number(fromKey.slice(0, 4));
  const lastY = Number(toKey.slice(0, 4));
  const out: { from: number; to: number }[] = [];
  for (let y = firstY; y <= lastY; y++) {
    const a = y === firstY ? fromKey : `${y}-01-01`;
    const b = y === lastY ? toKey : `${y}-12-31`;
    out.push({ from: dayRange(a, timeZone).from, to: dayRange(b, timeZone).to });
  }
  return out;
}
