import type { PointOut } from "@outside/shared";
import { describe, expect, it } from "vitest";
import { elevationDomain, speedKmh } from "../src/map/trackColor";

const pt = (ts: number, lon: number, o: Partial<PointOut> = {}): PointOut => ({
  ts,
  lat: 0,
  lon,
  acc: null,
  alt: null,
  spd: null,
  brg: null,
  src: null,
  batt: null,
  ...o,
});

describe("track colouring", () => {
  it("speed: reported when the point has it, else implied from the previous point", () => {
    // 0.001° of longitude at the equator is about 111 m; in 10 s that's about 40 km/h.
    const pts = [pt(0, 0), pt(10_000, 0.001), pt(20_000, 0.002, { spd: 5 }), pt(20 * 60_000, 0.003)];
    expect(speedKmh(pts, 0)).toBeNull();
    expect(speedKmh(pts, 1)).toBeCloseTo(40, 0);
    expect(speedKmh(pts, 2)).toBe(18);
    expect(speedKmh(pts, 3)).toBeNull(); // after a gap, nothing to imply it from
  });

  it("elevation range ignores the noisy extremes and is never flat", () => {
    const alts = [0, ...Array.from({ length: 98 }, (_, i) => 100 + i), 5000];
    expect(elevationDomain([alts.map((alt, i) => pt(i, 0, { alt }))])).toEqual([104, 194]);
    expect(elevationDomain([[pt(0, 0, { alt: 50 }), pt(1, 0, { alt: 52 })]])).toEqual([45, 55]);
    expect(elevationDomain([[pt(0, 0)]])).toBeNull();
  });
});
