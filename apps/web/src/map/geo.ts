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
