// Where a track's drawn line breaks (web and phone alike): only at a gap in time that also covers distance.
// A long gap that picks up where it left off (standing still: the phone records little, and processing drops
// the jitter) is the same line; one that ends far away is missing data, not a straight trip.

/** Fixes further apart in time than this may break the line… */
export const LINE_BREAK_GAP_MS = 15 * 60_000;
/** …if they're also further apart than this. */
export const LINE_BREAK_MIN_M = 500;

type At = { ts: number; lat: number; lon: number };

const RAD = Math.PI / 180;

/** Great-circle distance in metres (haversine). */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Whether the line breaks between consecutive fixes `a` and `b`. */
export const isLineBreak = (a: At, b: At): boolean =>
  b.ts - a.ts > LINE_BREAK_GAP_MS && distanceM(a, b) > LINE_BREAK_MIN_M;
