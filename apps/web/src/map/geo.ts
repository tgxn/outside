import type { LivePosition, PointOut } from "@outside/shared";
import type { Feature, FeatureCollection, LineString, Point } from "geojson";
import { robustBounds } from "./overlays";

/** Gaps longer than this split the line, so missing data isn't drawn as a straight jump. */
export const LINE_GAP_MS = 15 * 60 * 1000;

export function lineFeatures(points: PointOut[], gapMs = LINE_GAP_MS): FeatureCollection<LineString> {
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
