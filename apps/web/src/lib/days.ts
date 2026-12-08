// Calendar days and day ranges, as the map's timeline and date picker use them. A day number counts days
// since 1970-01-01 on the calendar, with no timezone; which instants a day covers is the viewer's
// timezone's business (dayRange in @outside/shared).
import { tzOffsetMs, zonedTime } from "@outside/shared";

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

/** "YYYY-MM-DDTHH:mm" in a timezone, for a datetime-local input. */
export function toLocalInput(ms: number, tz: string): string {
  return new Date(ms + tzOffsetMs(ms, tz)).toISOString().slice(0, 16);
}

/** The instant a datetime-local value means in a timezone, or null if it isn't one. */
export function fromLocalInput(v: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  return m ? zonedTime(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, tz) : null;
}
