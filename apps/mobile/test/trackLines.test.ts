import type { LinesResponse } from "@outside/shared";
import { describe, expect, it } from "vitest";
import { continueLine, lastOf, lineFeatures, linesParts, splitLine } from "../src/lib/trackLines";

const MIN = 60_000;
// About 1.1 km apart per 0.01° of latitude.
const at = (min: number, lat: number) => ({ ts: min * MIN, lon: 150, lat });

describe("track lines", () => {
  it("breaks only where a long gap also covers distance", () => {
    const parts = splitLine([at(0, -33), at(1, -33.001), at(60, -33.001), at(120, -33.02), at(121, -33.021)]);
    // Standing still for an hour stays one line; turning up a kilometre away after another hour breaks it.
    expect(parts.map((p) => p.length)).toEqual([3, 2]);
  });

  it("reads day lines in order across years", () => {
    const r = (day: string, ts: number): LinesResponse => ({
      lod: "mid",
      tracks: {
        t: {
          days: [
            {
              day,
              parts: [
                [
                  [150, -33, ts],
                  [150.1, -33, ts + MIN, 12],
                ],
              ],
            },
          ],
        },
      },
    });
    const parts = linesParts([r("2023-12-31", 0), undefined, r("2024-01-01", 10 * MIN)], "t");
    expect(parts).toEqual([
      [
        { lon: 150, lat: -33, ts: 0 },
        { lon: 150.1, lat: -33, ts: MIN },
      ],
      [
        { lon: 150, lat: -33, ts: 10 * MIN },
        { lon: 150.1, lat: -33, ts: 11 * MIN },
      ],
    ]);
    expect(linesParts([r("2024-01-01", 0)], "other")).toEqual([]);
  });

  it("continues a line from its last fix, breaking where it breaks", () => {
    const line = [[at(0, -33), at(1, -33.001)]];
    expect(continueLine(line, [])).toBe(line);
    expect(continueLine(line, [at(2, -33.002)])).toEqual([...line, [at(1, -33.001), at(2, -33.002)]]);
    expect(continueLine(line, [at(60, -33.05)])).toEqual([...line, [at(1, -33.001)], [at(60, -33.05)]]);
    expect(continueLine([], [at(0, -33)])).toEqual([[at(0, -33)]]);
    expect(lastOf([[at(0, -33)], []])).toEqual(at(0, -33));
  });

  it("draws parts of two fixes or more", () => {
    const f = lineFeatures([[at(0, -33)], [at(0, -33), at(1, -33.001)]], "#f00");
    expect(f).toHaveLength(1);
    expect(f[0]!.properties).toEqual({ color: "#f00" });
    expect(f[0]!.geometry.coordinates).toEqual([
      [150, -33],
      [150, -33.001],
    ]);
  });
});
