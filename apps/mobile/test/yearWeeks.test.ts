import type { DayCount } from "@outside/shared";
import { describe, expect, it } from "vitest";
import { yearWeeks } from "../src/lib/yearWeeks";

const days: DayCount[] = [
  { day: "2026-01-01", count: 10, byTrack: { a: 6, b: 4 }, distanceM: 1000 },
  { day: "2026-01-04", count: 5, byTrack: { a: 5 }, distanceM: 500 },
  { day: "2026-01-05", count: 7, byTrack: { b: 7 } },
  { day: "2025-12-31", count: 99, byTrack: { a: 99 } },
  { day: "2026-12-31", count: 3, byTrack: { a: 3 }, distanceM: 300 },
];

describe("yearWeeks", () => {
  it("covers the year in Monday weeks, from the week holding 1 January", () => {
    // 1 January 2026 is a Thursday, so the first week starts on Monday 29 December 2025.
    const w = yearWeeks(2026, [], "points");
    expect(w[0]!.start).toBe("2025-12-29");
    expect(w.at(-1)!.start).toBe("2026-12-28");
    expect(w).toHaveLength(53);
  });
  it("sums points per track, and distance unsplit", () => {
    const pts = yearWeeks(2026, days, "points");
    // The first week holds 31 Dec (fetched with an earlier year, but it's in this week) and 1–4 Jan.
    expect(pts[0]!.total).toBe(114);
    expect(Object.fromEntries(pts[0]!.parts)).toEqual({ a: 110, b: 4 });
    expect(pts[1]!.parts).toEqual([["b", 7]]);
    const dist = yearWeeks(2026, days, "distance");
    expect(dist[0]!.parts).toEqual([["", 1500]]);
    // A day without a distance adds nothing to the distance bars.
    expect(dist[1]!.total).toBe(0);
    expect(dist.at(-1)!.total).toBe(300);
  });
});
