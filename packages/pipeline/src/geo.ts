// Small geodesy helpers. Accurate enough for point-to-point legs (haversine) and for a local
// metric frame across a day's extent (equirectangular around an origin).

const R = 6_371_008.8;
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function distM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export interface LatLon {
  lat: number;
  lon: number;
}

export const dist = (a: LatLon, b: LatLon): number => distM(a.lat, a.lon, b.lat, b.lon);

/** A local east/north frame in metres around an origin. */
export interface Enu {
  toXY(lat: number, lon: number): [number, number];
  toLatLon(x: number, y: number): [number, number];
}

export function enu(lat0: number, lon0: number): Enu {
  const ky = R * RAD;
  const kx = ky * Math.cos(lat0 * RAD);
  return {
    toXY: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

/** Weighted median of values (weights > 0). */
export function weightedMedian(values: number[], weights: number[]): number {
  const idx = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const total = weights.reduce((s, w) => s + w, 0);
  let acc = 0;
  for (const i of idx) {
    acc += weights[i]!;
    if (acc >= total / 2) return values[i]!;
  }
  return values[idx[idx.length - 1]!]!;
}

/** Weighted percentile (q in 0..1) of values. */
export function weightedPercentile(values: number[], weights: number[], q: number): number {
  if (values.length === 0) return 0;
  const idx = values.map((_, i) => i).sort((a, b) => values[a]! - values[b]!);
  const total = weights.reduce((s, w) => s + w, 0);
  let acc = 0;
  for (const i of idx) {
    acc += weights[i]!;
    if (acc >= total * q) return values[i]!;
  }
  return values[idx[idx.length - 1]!]!;
}
