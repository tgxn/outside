// Speed, heading and altitude for the map's live row (src/liveStats.tsx) and its location dot
// (src/locationPuck.tsx), from the tracker's fixes.

/** Below this speed (m/s) the phone counts as still: a bearing there is noise, so no heading is shown. */
export const STILL_SPEED = 0.5;

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type CompassPoint = (typeof POINTS)[number];

/** A bearing in [0, 360). */
const norm = (deg: number) => ((deg % 360) + 360) % 360;

/** The nearest of the eight compass points to a bearing (degrees clockwise from north). */
export function compassPoint(deg: number): CompassPoint {
  return POINTS[Math.round(norm(deg) / 45) % 8]!;
}

/** "5.4 km/h" below 10 km/h, "37 km/h" above. */
export function formatSpeed(mps: number): string {
  const kmh = Math.max(0, mps) * 3.6;
  return `${kmh < 10 ? kmh.toFixed(1) : Math.round(kmh)} km/h`;
}

/** The direction of travel to show: the bearing while moving, else null (a still phone's bearing is noise). */
export function movingHeading(speed: number | null, bearing: number | null): number | null {
  return bearing !== null && (speed === null || speed >= STILL_SPEED) ? bearing : null;
}

/** "SW 224°". */
export function formatHeading(deg: number): string {
  return `${compassPoint(deg)} ${Math.round(norm(deg)) % 360}°`;
}

export type AltSample = { ts: number; alt: number };
export type AltTrend = "up" | "down" | "level";

/** The trend looks at the last minute of altitudes. */
export const TREND_WINDOW_MS = 60_000;
/** It needs samples spanning at least this long, so a couple of readings can't make one. */
const TREND_MIN_SPAN_MS = 15_000;
/** Climbing or descending faster than this (m/s; 3 m a minute) is a trend; GPS altitude drifts slower. */
const TREND_MIN_RATE = 0.05;

/** Appends a sample and drops those older than the window (and any out of order). */
export function addAltSample(samples: AltSample[], s: AltSample): AltSample[] {
  const last = samples[samples.length - 1];
  if (last && s.ts <= last.ts) return samples;
  return [...samples.filter((x) => s.ts - x.ts <= TREND_WINDOW_MS), s];
}

/**
 * Up, down or level over the window, from the least-squares slope of altitude against time (GPS
 * altitude jumps by metres between fixes, so the first and last alone would flicker). Null until there
 * is enough to tell.
 */
export function altitudeTrend(samples: AltSample[]): AltTrend | null {
  if (samples.length < 3) return null;
  const t0 = samples[0]!.ts;
  if (samples[samples.length - 1]!.ts - t0 < TREND_MIN_SPAN_MS) return null;
  const n = samples.length;
  let st = 0,
    sa = 0;
  for (const s of samples) {
    st += (s.ts - t0) / 1000;
    sa += s.alt;
  }
  const mt = st / n,
    ma = sa / n;
  let num = 0,
    den = 0;
  for (const s of samples) {
    const dt = (s.ts - t0) / 1000 - mt;
    num += dt * (s.alt - ma);
    den += dt * dt;
  }
  const rate = num / den;
  return rate > TREND_MIN_RATE ? "up" : rate < -TREND_MIN_RATE ? "down" : "level";
}
