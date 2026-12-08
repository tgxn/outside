// Time helpers. The API speaks epoch ms UTC; day boundaries follow an IANA timezone
// (the owner's users.timezone). Pure functions, no dependencies (Intl only).

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(timeZone, f);
  }
  return f;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(ms: number, timeZone: string): ZonedParts {
  const out: Record<string, number> = {};
  for (const p of dtf(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    year: out.year ?? 1970,
    month: out.month ?? 1,
    day: out.day ?? 1,
    hour: (out.hour ?? 0) % 24,
    minute: out.minute ?? 0,
    second: out.second ?? 0,
  };
}

export const toMs = (d: Date): number => d.getTime();
export const fromMs = (ms: number): Date => new Date(ms);

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Offset of `timeZone` from UTC at the given instant, in ms (e.g. +10h → 36_000_000). */
export function tzOffsetMs(ms: number, timeZone: string): number {
  const base = Math.floor(ms / 1000) * 1000;
  const p = zonedParts(base, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - base;
}

/** UTC instant of a wall-clock time on a calendar date in `timeZone` (month 1–12). */
export function zonedTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // The offset at the wall time read as UTC is close; the offset at that first guess is exact.
  const first = wall - tzOffsetMs(wall, timeZone);
  return wall - tzOffsetMs(first, timeZone);
}

/** UTC instant of local midnight on the given calendar date in `timeZone`. */
export const zonedMidnight = (year: number, month: number, day: number, timeZone: string): number =>
  zonedTime(year, month, day, 0, 0, timeZone);

/** "YYYY-MM-DD" of the instant in `timeZone`. */
export function dayKey(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Whether a string is a "YYYY-MM-DD" day key. */
export const isDayKey = (s: string): boolean => DAY_RE.test(s);

export function parseDayKey(day: string): { year: number; month: number; day: number } {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`Invalid day key: ${day}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/** Add whole calendar days to a day key. */
export function addDays(day: string, n: number): string {
  const d = parseDayKey(day);
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return t.toISOString().slice(0, 10);
}

/** [from, to) epoch ms covering the local calendar day in `timeZone`. */
export function dayRange(day: string, timeZone: string): { from: number; to: number } {
  const d = parseDayKey(day);
  const next = parseDayKey(addDays(day, 1));
  return {
    from: zonedMidnight(d.year, d.month, d.day, timeZone),
    to: zonedMidnight(next.year, next.month, next.day, timeZone),
  };
}
