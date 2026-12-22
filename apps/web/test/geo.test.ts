import { describe, expect, it } from "vitest";
import { extent, featureBounds, lineFeatures, robustBounds, type Viewport, viewportTest } from "../src/lib/geo";

/** A north-up view: corners clockwise from the top left. */
const box = (w: number, s: number, e: number, n: number): Viewport => [
  [w, n],
  [e, n],
  [e, s],
  [w, s],
];

describe("viewportTest", () => {
  it("keeps points inside a north-up view and drops those outside", () => {
    const on = viewportTest(box(115, -32.1, 116, -31.8));
    expect(on(115.86, -31.95)).toBe(true);
    expect(on(116.5, -31.95)).toBe(false);
    expect(on(115.86, -32.5)).toBe(false);
  });

  it("follows a rotated view, not its bounding box", () => {
    // A diamond: the view turned 45°, centred on (0, 0).
    const on = viewportTest([
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ]);
    expect(on(0, 0)).toBe(true);
    expect(on(0.4, 0.4)).toBe(true);
    // Inside the bounding box, outside the diamond.
    expect(on(0.9, 0.9)).toBe(false);
  });

  it("finds points across the antimeridian", () => {
    // Unwrapped longitudes, as the map gives them: 170°E to 170°W.
    const on = viewportTest(box(170, -20, 190, -10));
    expect(on(178, -15)).toBe(true);
    expect(on(-175, -15)).toBe(true);
    expect(on(-160, -15)).toBe(false);
    expect(on(160, -15)).toBe(false);
  });

  it("matches every copy of the world when zoomed far out", () => {
    const on = viewportTest(box(-400, -80, 400, 80));
    expect(on(0, 0)).toBe(true);
    expect(on(179, 10)).toBe(true);
    expect(on(-179, -10)).toBe(true);
  });
});

describe("bounds and lines", () => {
  it("extent is every coordinate; robust bounds ignore the extreme 1% of many", () => {
    expect(extent([])).toBeNull();
    expect(
      extent([
        [1, 2],
        [3, -4],
        [-5, 6],
      ]),
    ).toEqual([-5, -4, 3, 6]);
    const xs = Array.from({ length: 200 }, (_, i) => i / 100);
    const ys = xs.map(() => 0);
    xs[0] = -170; // one mislocated fix
    expect(robustBounds(xs, ys)![0]).toBeGreaterThan(0);
    expect(featureBounds([{ type: "FeatureCollection", features: [] }])).toBeNull();
  });

  it("splits lines at long gaps and drops single points", () => {
    const p = (ts: number, lon: number) => ({ ts, lon, lat: 0 });
    const fc = lineFeatures([
      p(0, 0),
      p(60_000, 1),
      p(60_000 + 16 * 60_000, 2),
      p(60_000 + 17 * 60_000, 3),
      p(99 * 3_600_000, 4),
    ]);
    expect(fc.features.map((f) => f.geometry.coordinates.map((c) => c[0]))).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it("keeps a long gap that picks up where it left off as one line", () => {
    // An hour apart but ~300 m apart (standing still): one line.
    const fc = lineFeatures([
      { ts: 0, lon: 0, lat: 0 },
      { ts: 3_600_000, lon: 0.0027, lat: 0 },
      { ts: 3_660_000, lon: 0.003, lat: 0 },
    ]);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0]!.geometry.coordinates).toHaveLength(3);
  });
});
