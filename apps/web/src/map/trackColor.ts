// Colouring tracks by speed or elevation, and finding the point under the cursor (hover marker).
// Gradients are drawn as one short line per pair of points, each with its value, so MapLibre can
// colour them with a data-driven `interpolate` (a `line-gradient` can only follow line progress).
import type { PointOut } from "@outside/shared";
import type { Feature, FeatureCollection, LineString, Position } from "geojson";
import { LINE_GAP_MS } from "./geo";

export type ColorBy = "track" | "speed" | "elevation" | "activity";

/**
 * Speed bands (km/h, from → colour): distinct steps rather than a blend, so 60 and 70 look different.
 * Walking and cycling in blues; 20–120 every 10 km/h along the Turbo palette (blue → green → yellow
 * → orange → dark red); then a hard switch to magenta over 120, purple to 200, and 200+ (flights).
 */
export const SPEED_BANDS: [number, string][] = [
  [0, "#4662d7"],
  [6, "#3e9bfe"],
  [12, "#1bcfd4"],
  [20, "#24eca6"],
  [30, "#61fc6c"],
  [40, "#a4fc3c"],
  [50, "#d1e834"],
  [60, "#f3c63a"],
  [70, "#fe9b2d"],
  [80, "#f36315"],
  [90, "#d93806"],
  [100, "#b11901"],
  [110, "#7a0403"],
  [120, "#f03ec3"],
  [160, "#9c36b5"],
  [200, "#5f3dc4"],
];
/** Stretches with no speed, altitude or activity: grey, the same in every colouring. */
export const NO_DATA_COLOR = "#adb5bd";

/** The top of the speed scale: faster is drawn (and labelled) as 200+. */
export const SPEED_CAP_KMH = 200;

/** "60–70 km/h", "200+ km/h". */
export function speedBandLabel(i: number): string {
  const from = SPEED_BANDS[i]![0];
  const to = SPEED_BANDS[i + 1]?.[0];
  return to === undefined ? `${from}+ km/h` : `${from}–${to} km/h`;
}

/** Elevation: low to high across the view's own range (5th–95th percentile). */
export const ELEVATION_COLORS = ["#2b8a3e", "#82c91e", "#fcc419", "#f76707", "#c92a2a", "#862e9c"];

const R = 6_371_000;
export function distM(a: Position, b: Position): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1]! - a[1]!) * toRad;
  const dLon = (b[0]! - a[0]!) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1]! * toRad) * Math.cos(b[1]! * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Speed at a point in km/h: the reported speed, else implied by the previous point. */
export function speedKmh(points: PointOut[], i: number): number | null {
  const p = points[i]!;
  if (p.spd !== null && p.spd >= 0) return p.spd * 3.6;
  const q = points[i - 1];
  if (!q || p.ts - q.ts <= 0 || p.ts - q.ts > LINE_GAP_MS) return null;
  return (distM([q.lon, q.lat], [p.lon, p.lat]) / ((p.ts - q.ts) / 1000)) * 3.6;
}

/** [low, high] altitude over the shown points, ignoring the extreme 5% each side (GPS altitude is noisy). */
export function elevationDomain(pointSets: PointOut[][], extra: number[] = []): [number, number] | null {
  const alts = [
    ...pointSets
      .flat()
      .map((p) => p.alt)
      .filter((a): a is number => a !== null),
    ...extra,
  ].sort((a, b) => a - b);
  if (alts.length < 2) return null;
  const lo = alts[Math.floor(alts.length * 0.05)]!;
  const hi = alts[Math.floor(alts.length * 0.95)]!;
  return hi - lo < 10 ? [lo - 5, lo + 5] : [lo, hi];
}

/** Each pair of consecutive points as a short line carrying `v` (km/h or metres); gaps are skipped. */
export function gradientFeatures(points: PointOut[], by: "speed" | "elevation"): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (b.ts - a.ts > LINE_GAP_MS) continue;
    const v = by === "speed" ? speedKmh(points, i) : b.alt !== null && a.alt !== null ? (a.alt + b.alt) / 2 : null;
    // No value (no altitude, or no speed to report or imply): still drawn, in NO_DATA_COLOR.
    features.push({
      type: "Feature",
      properties: v === null ? {} : { v },
      geometry: {
        type: "LineString",
        coordinates: [
          [a.lon, a.lat],
          [b.lon, b.lat],
        ],
      },
    });
  }
  return { type: "FeatureCollection", features };
}

/** Stretches of one mode as one line, carrying `color` (consecutive points with the same mode merge). */
function modeRuns(
  coords: { lon: number; lat: number; ts: number }[],
  modeAt: (ts: number) => string,
  colorOf: (mode: string) => string,
): Feature<LineString>[] {
  const out: Feature<LineString>[] = [];
  let cur: Position[] = [];
  let curMode: string | null = null;
  const flush = () => {
    if (cur.length > 1 && curMode)
      out.push({
        type: "Feature",
        properties: { color: colorOf(curMode), mode: curMode },
        geometry: { type: "LineString", coordinates: cur },
      });
  };
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]!;
    const b = coords[i]!;
    if (b.ts - a.ts > LINE_GAP_MS) {
      flush();
      cur = [];
      curMode = null;
      continue;
    }
    const m = modeAt((a.ts + b.ts) / 2);
    if (m !== curMode) {
      flush();
      cur = [[a.lon, a.lat]];
      curMode = m;
    }
    cur.push([b.lon, b.lat]);
  }
  flush();
  return out;
}

/** A track's points coloured by the mode of the visit or trip each stretch falls in. */
export function activityFeatures(
  points: PointOut[],
  modeAt: (ts: number) => string,
  colorOf: (mode: string) => string,
): FeatureCollection<LineString> {
  return { type: "FeatureCollection", features: modeRuns(points, modeAt, colorOf) };
}

/** Day lines ([lon, lat, t] vertices) coloured the same way. */
export function lineActivityFeatures(
  fc: FeatureCollection,
  modeAt: (ts: number) => string,
  colorOf: (mode: string) => string,
): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (const f of fc.features) {
    const parts = f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [];
    for (const part of parts)
      features.push(
        ...modeRuns(
          part.map((c) => ({ lon: c[0]!, lat: c[1]!, ts: c[2] ?? 0 })),
          modeAt,
          colorOf,
        ),
      );
  }
  return { type: "FeatureCollection", features };
}

/** Day lines with altitudes ([lon, lat, t, alt] vertices, `alt=1`) coloured by elevation. */
export function lineElevationFeatures(fc: FeatureCollection): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (const f of fc.features) {
    const parts = f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [];
    for (const part of parts)
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1]!;
        const b = part[i]!;
        const known = typeof a[3] === "number" && typeof b[3] === "number";
        features.push({
          type: "Feature",
          properties: known ? { v: ((a[3] as number) + (b[3] as number)) / 2 } : {},
          geometry: {
            type: "LineString",
            coordinates: [
              [a[0]!, a[1]!],
              [b[0]!, b[1]!],
            ],
          },
        });
      }
  }
  return { type: "FeatureCollection", features };
}

/** Altitudes carried by day-line vertices (the 4th coordinate, with `alt=1`). */
export function lineAltitudes(fcs: FeatureCollection[]): number[] {
  const out: number[] = [];
  for (const fc of fcs)
    for (const f of fc.features)
      if (f.geometry.type === "MultiLineString")
        for (const part of f.geometry.coordinates) for (const c of part) if (typeof c[3] === "number") out.push(c[3]);
  return out;
}

/** Day lines ([lon, lat, t] vertices) coloured by the speed implied between vertices. */
export function lineSpeedFeatures(fc: FeatureCollection): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  for (const f of fc.features) {
    const parts =
      f.geometry.type === "MultiLineString"
        ? f.geometry.coordinates
        : f.geometry.type === "LineString"
          ? [f.geometry.coordinates]
          : [];
    for (const part of parts)
      for (let i = 1; i < part.length; i++) {
        const a = part[i - 1]!;
        const b = part[i]!;
        const dt = ((b[2] ?? 0) - (a[2] ?? 0)) / 1000;
        if (dt <= 0) continue;
        features.push({
          type: "Feature",
          properties: { v: (distM(a, b) / dt) * 3.6 },
          geometry: {
            type: "LineString",
            coordinates: [
              [a[0]!, a[1]!],
              [b[0]!, b[1]!],
            ],
          },
        });
      }
  }
  return { type: "FeatureCollection", features };
}

/** The data-driven `line-color` for a gradient. */
export function gradientColor(by: "speed" | "elevation", domain: [number, number] | null): unknown[] {
  const known =
    by === "speed"
      ? ["step", ["get", "v"], SPEED_BANDS[0]![1], ...SPEED_BANDS.slice(1).flat()]
      : (() => {
          const [lo, hi] = domain ?? [0, 100];
          const step = (hi - lo) / (ELEVATION_COLORS.length - 1);
          return ["interpolate", ["linear"], ["get", "v"], ...ELEVATION_COLORS.flatMap((c, i) => [lo + i * step, c])];
        })();
  // Stretches without a value are grey rather than missing, so the track stays continuous.
  return ["case", ["has", "v"], known, NO_DATA_COLOR];
}

/** A point snapped from the cursor: on a loaded point (short ranges) or a day-line vertex (long ranges). */
export interface Snap {
  trackId: string;
  lon: number;
  lat: number;
  ts: number;
  /** The loaded point, when the view has points (not day lines). */
  point: PointOut | null;
  /** km/h, reported or implied. */
  speed: number | null;
  /** Travel mode key at this time, when visits & trips are loaded (activity colouring). */
  mode?: string;
  /** Altitude (m): the loaded point's, or the day-line vertex's (elevation colouring). */
  alt: number | null;
}

/** The band a speed falls in (index into SPEED_BANDS). */
export function speedBand(kmh: number): number {
  let i = 0;
  while (i + 1 < SPEED_BANDS.length && kmh >= SPEED_BANDS[i + 1]![0]) i++;
  return i;
}

/** The elevation colour for an altitude, as the map draws it. */
export function elevationColor(alt: number, domain: [number, number] | null): string {
  const [lo, hi] = domain ?? [0, 100];
  const f = Math.min(1, Math.max(0, (alt - lo) / (hi - lo || 1)));
  return ELEVATION_COLORS[Math.round(f * (ELEVATION_COLORS.length - 1))]!;
}

/** Nearest point by ground distance (cheap equirectangular approximation). */
export function nearestPoint(points: PointOut[], lon: number, lat: number): number {
  const k = Math.cos((lat * Math.PI) / 180);
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const dx = (p.lon - lon) * k;
    const dy = p.lat - lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Nearest day-line vertex, with the speed implied by its neighbour. */
export function nearestVertex(
  fc: FeatureCollection,
  lon: number,
  lat: number,
): { lon: number; lat: number; ts: number; speed: number | null; alt: number | null } | null {
  const k = Math.cos((lat * Math.PI) / 180);
  let best: { lon: number; lat: number; ts: number; speed: number | null; alt: number | null } | null = null;
  let bestD = Infinity;
  for (const f of fc.features) {
    const parts = f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [];
    for (const part of parts)
      for (let i = 0; i < part.length; i++) {
        const c = part[i]!;
        const dx = (c[0]! - lon) * k;
        const dy = c[1]! - lat;
        const d = dx * dx + dy * dy;
        if (d >= bestD) continue;
        bestD = d;
        const n = part[i - 1] ?? part[i + 1];
        const dt = n ? Math.abs((c[2] ?? 0) - (n[2] ?? 0)) / 1000 : 0;
        best = {
          lon: c[0]!,
          lat: c[1]!,
          ts: c[2] ?? 0,
          speed: n && dt > 0 ? (distM(c, n) / dt) * 3.6 : null,
          alt: typeof c[3] === "number" ? c[3] : null,
        };
      }
  }
  return best;
}
