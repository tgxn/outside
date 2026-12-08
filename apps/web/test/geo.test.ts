import { describe, expect, it } from "vitest";
import { type Viewport, viewportTest } from "../src/map/geo";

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
