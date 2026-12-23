import { describe, expect, it } from "vitest";
import {
  addAltSample,
  type AltSample,
  altitudeTrend,
  compassPoint,
  formatHeading,
  formatSpeed,
  movingHeading,
  TREND_WINDOW_MS,
} from "../src/lib/motion";

/** One sample a second for `secs` seconds, climbing `rate` m/s from 100 m, plus `noise(i)`. */
const climb = (secs: number, rate: number, noise: (i: number) => number = () => 0): AltSample[] =>
  Array.from({ length: secs + 1 }, (_, i) => ({ ts: 1_000_000 + i * 1000, alt: 100 + rate * i + noise(i) }));

describe("compassPoint", () => {
  it("picks the nearest of eight points", () => {
    expect([0, 44, 46, 90, 135, 180, 224, 270, 315].map(compassPoint)).toEqual([
      "N",
      "NE",
      "NE",
      "E",
      "SE",
      "S",
      "SW",
      "W",
      "NW",
    ]);
  });
  it("wraps around north", () => {
    expect(compassPoint(338)).toBe("N");
    expect(compassPoint(360)).toBe("N");
    expect(compassPoint(-90)).toBe("W");
  });
});

describe("movingHeading", () => {
  it("shows the bearing while moving", () => {
    expect(movingHeading(1.2, 90)).toBe(90);
    expect(movingHeading(null, 0)).toBe(0);
  });

  it("hides it when still or unknown", () => {
    expect(movingHeading(0.2, 90)).toBeNull();
    expect(movingHeading(5, null)).toBeNull();
  });
});

describe("formatHeading", () => {
  it("gives the point and the rounded bearing", () => {
    expect(formatHeading(224.4)).toBe("SW 224°");
    expect(formatHeading(359.7)).toBe("N 0°");
  });
});

describe("formatSpeed", () => {
  it("shows km/h, with a decimal only below 10", () => {
    expect(formatSpeed(1.5)).toBe("5.4 km/h");
    expect(formatSpeed(10.3)).toBe("37 km/h");
    expect(formatSpeed(-0.2)).toBe("0.0 km/h");
  });
});

describe("addAltSample", () => {
  it("keeps only the last window, and ignores samples out of order", () => {
    let s: AltSample[] = [];
    s = addAltSample(s, { ts: 0, alt: 1 });
    s = addAltSample(s, { ts: 1000, alt: 2 });
    expect(addAltSample(s, { ts: 1000, alt: 9 })).toBe(s);
    s = addAltSample(s, { ts: TREND_WINDOW_MS + 500, alt: 3 });
    expect(s.map((x) => x.ts)).toEqual([1000, TREND_WINDOW_MS + 500]);
  });
});

describe("altitudeTrend", () => {
  it("needs a few samples over 15 s", () => {
    expect(altitudeTrend(climb(1, 1))).toBeNull();
    expect(altitudeTrend(climb(10, 1))).toBeNull();
    expect(altitudeTrend(climb(20, 1))).toBe("up");
  });
  it("tells climbing, descending and level apart", () => {
    expect(altitudeTrend(climb(60, 0.1))).toBe("up");
    expect(altitudeTrend(climb(60, -0.1))).toBe("down");
    expect(altitudeTrend(climb(60, 0.01))).toBe("level");
  });
  it("sees through GPS altitude jumping between fixes", () => {
    // ±4 m alternating jitter on a slow climb (6 m a minute) still reads as up, and on flat ground as level.
    const jitter = (i: number) => (i % 2 ? 4 : -4);
    expect(altitudeTrend(climb(60, 0.1, jitter))).toBe("up");
    expect(altitudeTrend(climb(60, 0, jitter))).toBe("level");
  });
});
