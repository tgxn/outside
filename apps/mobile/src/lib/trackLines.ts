// The map's track lines (app/(paired)/map.tsx), as parts: runs of fixes drawn as one line. A few days come
// as points, split where the line breaks (isLineBreak, as on the web); longer spans as the server's day lines
// (GET /lines), already split. This phone's own line then continues with fixes the server hasn't drawn yet.
import { isLineBreak, type LinesResponse } from "@outside/shared";
import type { Feature, LineString } from "geojson";

export type Coord = { ts: number; lon: number; lat: number };

/** Points in time order, split where a long gap also covers distance: standing still is one line. */
export function splitLine(coords: Coord[]): Coord[][] {
  const parts: Coord[][] = [];
  let cur: Coord[] = [];
  for (const p of coords) {
    const last = cur[cur.length - 1];
    if (last && isLineBreak(last, p)) {
      parts.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** One track's day lines across the responses (a year each), in order. */
export function linesParts(responses: (LinesResponse | undefined)[], trackId: string): Coord[][] {
  const parts: Coord[][] = [];
  for (const r of responses)
    for (const d of r?.tracks[trackId]?.days ?? [])
      for (const part of d.parts) parts.push(part.map(([lon, lat, ts]) => ({ lon, lat, ts })));
  return parts;
}

/** The last fix of a line, if it has one. */
export function lastOf(parts: Coord[][]): Coord | undefined {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!;
    if (p.length) return p[p.length - 1];
  }
  return undefined;
}

/** The line, continued from its last fix by `more` (later fixes, in order), breaking where it breaks. */
export function continueLine(parts: Coord[][], more: Coord[]): Coord[][] {
  if (more.length === 0) return parts;
  const last = lastOf(parts);
  return [...parts, ...splitLine(last ? [last, ...more] : more)];
}

/** LineString features for the data-driven paint, each carrying `color`; single-fix parts draw nothing. */
export function lineFeatures(parts: Coord[][], color: string): Feature<LineString>[] {
  return parts
    .filter((p) => p.length > 1)
    .map((p) => ({
      type: "Feature",
      properties: { color },
      geometry: { type: "LineString", coordinates: p.map((c) => [c.lon, c.lat]) },
    }));
}
