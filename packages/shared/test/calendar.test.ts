import { describe, expect, it } from "vitest";
import { addMonths, heatLevel, heatThresholds, monthWeeks } from "../src/calendar";
import type { DayCount } from "../src/types";

const day = (n: number, count: number, distanceM?: number): DayCount => ({
  day: `2026-01-${String(n).padStart(2, "0")}`,
  count,
  ...(distanceM === undefined ? {} : { distanceM }),
});

describe("addMonths", () => {
  it("steps across years", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-03", 14)).toBe("2027-05");
  });
});

describe("monthWeeks", () => {
  it("lays a month out Monday first, padded to six rows", () => {
    // December 2026 starts on a Tuesday and has 31 days.
    const w = monthWeeks("2026-12");
    expect(w).toHaveLength(6);
    expect(w[0]).toEqual([null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(w[4]).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", null, null, null]);
    expect(w[5]).toEqual([null, null, null, null, null, null, null]);
  });
  it("starts on the first row when the 1st is a Monday, and knows leap years", () => {
    // February 2027 starts on a Monday; 2028 is a leap year.
    expect(monthWeeks("2027-02")[0]![0]).toBe("2027-02-01");
    expect(monthWeeks("2028-02").flat().filter(Boolean)).toHaveLength(29);
  });
});

describe("heat levels", () => {
  const days = [day(1, 10, 1000), day(2, 20, 2000), day(3, 30, 3000), day(4, 40, 4000), day(5, 50, 400_000)];

  it("splits the days with data by quartile, so one big day doesn't flatten the rest", () => {
    const t = heatThresholds(days, "distance");
    expect(t).toEqual([2000, 3000, 4000]);
    expect(days.map((d) => heatLevel(d, "distance", t))).toEqual([1, 2, 3, 4, 4]);
  });
  it("is 0 without data, and at least 1 for a day with points but no distance", () => {
    const t = heatThresholds(days, "distance");
    expect(heatLevel(undefined, "distance", t)).toBe(0);
    expect(heatLevel(day(6, 0), "points", t)).toBe(0);
    expect(heatLevel(day(7, 99), "distance", t)).toBe(1);
  });
  it("colours by points when asked", () => {
    const t = heatThresholds(days, "points");
    expect(t).toEqual([20, 30, 40]);
    expect(heatLevel(day(8, 45), "points", t)).toBe(4);
  });
});
