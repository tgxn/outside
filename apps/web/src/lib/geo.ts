import type { LivePosition, PointOut } from "@outside/shared";
import type { Feature, FeatureCollection, LineString, Point } from "geojson";

/** Gaps longer than this split the line, so missing data isn't drawn as a straight jump. */
export const LINE_GAP_MS = 15 * 60 * 1000;

/** A track's points as lines, split where the time gap is longer than `gapMs`. */
export function lineFeatures(
  points: { ts: number; lon: number; lat: number }[],
  gapMs = LINE_GAP_MS,
): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  let current: number[][] = [];
  let lastTs = -Infinity;
  for (const p of points) {
    if (p.ts - lastTs > gapMs && current.length > 0) {
      if (current.length > 1)
        features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: current } });
      current = [];
    }
    current.push([p.lon, p.lat]);
    lastTs = p.ts;
  }
  if (current.length > 1)
    features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: current } });
  return { type: "FeatureCollection", features };
}

export function pointFeatures(trackId: string, points: PointOut[]): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: points.map((p) => ({
      type: "Feature",
      properties: { trackId, ts: p.ts, acc: p.acc, spd: p.spd, alt: p.alt, src: p.src, batt: p.batt },
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
    })),
  };
}

export function liveFeatures(items: LivePosition[], colorOf: (id: string) => string): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: items.map((p) => ({
      type: "Feature",
      properties: { trackId: p.trackId, ts: p.ts, color: colorOf(p.trackId) },
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
    })),
  };
}

/** [west, south, east, north] or null when empty (extreme 1% ignored, see robustBounds). */
export function boundsOf(pointSets: PointOut[][]): [number, number, number, number] | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const pts of pointSets)
    for (const p of pts) {
      xs.push(p.lon);
      ys.push(p.lat);
    }
  return robustBounds(xs, ys);
}

/**
 * What the map shows: the screen's four corners as [lon, lat], clockwise from the top left. Longitudes
 * aren't wrapped (a view across the antimeridian runs past 180), and a rotated map gives a tilted shape.
 */
export type Viewport = [number, number][];

const MAX_LAT = 85.0511;
const mercY = (lat: number) =>
  Math.log(Math.tan(Math.PI / 4 + (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 360));

/**
 * A test for whether a point is on screen. It works in Web Mercator, where the screen's edges are straight
 * lines even on a rotated map, and tries each copy of the world the view spans.
 */
export function viewportTest(view: Viewport): (lon: number, lat: number) => boolean {
  const corners = view.map(([x, y]) => [x, mercY(y)] as const);
  const xs = corners.map(([x]) => x);
  const west = Math.min(...xs);
  const east = Math.max(...xs);
  const inside = (x: number, y: number) => {
    let pos = 0;
    let neg = 0;
    corners.forEach(([ax, ay], i) => {
      const [bx, by] = corners[(i + 1) % corners.length]!;
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (cross > 0) pos++;
      else if (cross < 0) neg++;
    });
    return pos === 0 || neg === 0;
  };
  return (lon, lat) => {
    const y = mercY(lat);
    // The first copy of `lon` at or east of the view's west edge, then each copy after it.
    for (let x = lon + 360 * Math.ceil((west - lon) / 360); x <= east; x += 360) if (inside(x, y)) return true;
    return false;
  };
}

/** [west, south, east, north] of every coordinate, or null when there are none. */
export function extent(
  coords: Iterable<readonly [number, number] | number[]>,
): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon === undefined || lat === undefined) continue;
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  }
  return w === Infinity ? null : [w, s, e, n];
}

/**
 * [west, south, east, north] of the coordinates, or null. With many coordinates the extreme 1% on
 * each side is ignored, so one mislocated raw fix doesn't zoom the map out to the whole world.
 */
export function robustBounds(xs: number[], ys: number[]): [number, number, number, number] | null {
  if (xs.length === 0) return null;
  const sx = [...xs].sort((a, b) => a - b);
  const sy = [...ys].sort((a, b) => a - b);
  const trim = xs.length >= 100 ? Math.floor(xs.length * 0.01) : 0;
  const lo = trim;
  const hi = xs.length - 1 - trim;
  return [sx[lo]!, sy[lo]!, sx[hi]!, sy[hi]!];
}

export function featureBounds(collections: FeatureCollection[]): [number, number, number, number] | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const visit = (c: unknown) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number" && typeof c[1] === "number") {
      xs.push(c[0]);
      ys.push(c[1] as number);
      return;
    }
    for (const sub of c) visit(sub);
  };
  for (const fc of collections)
    for (const f of fc.features) if (f.geometry && "coordinates" in f.geometry) visit(f.geometry.coordinates);
  return robustBounds(xs, ys);
}
