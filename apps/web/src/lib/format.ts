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

/** "14:05". */
export const formatHm = (ts: number, tz: string) => fmt(tz, { hour: "2-digit", minute: "2-digit" }).format(ts);

/** "Tue, 3 Mar". */
export const formatDay = (ts: number, tz: string) =>
  fmt(tz, { weekday: "short", day: "numeric", month: "short" }).format(ts);

/** "Mar 2021". */
export const formatMonth = (ts: number, tz: string) => fmt(tz, { year: "numeric", month: "short" }).format(ts);

/** "Tue, 3 Mar 2021, 14:05:09", for a single moment shown in full (popups). */
export const formatFullDateTime = (ts: number, tz: string, seconds = true) =>
  fmt(tz, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  }).format(ts);

/** "Dec 2009 – Jan 2023", or one month when both ends fall in it. */
export function formatMonthRange(from: number, to: number, tz: string): string {
  const a = formatMonth(from, tz);
  const b = formatMonth(to, tz);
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

/** "40 s", "25 min", "2 h 5 min", "3 days" (sign ignored). */
export function formatDuration(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
}

/** "12.3 km/h", from a speed already in km/h. */
export const formatKmh = (kmh: number) => `${kmh.toFixed(1)} km/h`;

/** "850 m²", "1.25 km²". */
export const formatArea = (m2: number) =>
  m2 >= 1_000_000 ? `${(m2 / 1_000_000).toFixed(2)} km²` : `${formatCount(Math.round(m2))} m²`;

/** "512 B", "3.4 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

/** "in_bus" → "In bus". */
export const humanize = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
