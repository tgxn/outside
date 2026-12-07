const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(timeZone: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(opts)}`;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(undefined, { timeZone, ...opts });
    fmtCache.set(key, f);
  }
  return f;
}

export const formatTime = (ts: number, tz: string) =>
  fmt(tz, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(ts);

export const formatDateTime = (ts: number, tz: string) =>
  fmt(tz, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(ts);

export const formatDate = (ts: number, tz: string) =>
  fmt(tz, { year: "numeric", month: "short", day: "numeric" }).format(ts);

/** "Dec 2009 – Jan 2023", or one month when both ends fall in it. */
export function formatMonthRange(from: number, to: number, tz: string): string {
  const f = fmt(tz, { year: "numeric", month: "short" });
  const a = f.format(from);
  const b = f.format(to);
  return a === b ? a : `${a} – ${b}`;
}

export const formatDistance = (m: number) =>
  m >= 10_000
    ? `${formatCount(Math.round(m / 1000))} km`
    : m >= 1000
      ? `${(m / 1000).toFixed(1)} km`
      : `${Math.round(m)} m`;

export function formatAgo(ts: number | null, now = Date.now()): string {
  if (ts === null) return "never";
  const s = Math.round((now - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

export const formatCount = (n: number) => new Intl.NumberFormat().format(n);
