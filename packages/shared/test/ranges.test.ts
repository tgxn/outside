import { describe, expect, it } from "vitest";
import {
  clampToToday,
  dayKeyOf,
  dayNum,
  nextRange,
  presetRange,
  rangeAround,
  rangeUnit,
  selectionLabel,
  selectionRange,
  spanLod,
  stepRange,
  yearChunks,
} from "../src/ranges";

const d = dayNum;
const sel = (a: string, b: string) => ({ from: d(a), to: d(b) });
const keys = (s: { from: number; to: number }) => [dayKeyOf(s.from), dayKeyOf(s.to)];

describe("day numbers and ranges", () => {
  it("round-trips day keys", () => {
    expect(dayKeyOf(dayNum("2024-02-29"))).toBe("2024-02-29");
    expect(dayNum("1970-01-02")).toBe(1);
  });

  it("knows what a selection is", () => {
    expect(rangeUnit(sel("2024-03-05", "2024-03-05"))).toBe("day");
    expect(rangeUnit(sel("2024-03-04", "2024-03-10"))).toBe("week");
    expect(rangeUnit(sel("2024-02-01", "2024-02-29"))).toBe("month");
    expect(rangeUnit(sel("2024-01-01", "2024-12-31"))).toBe("year");
    expect(rangeUnit(sel("2024-01-03", "2024-01-20"))).toBe("range");
  });

  it("steps by calendar months and years, and by length otherwise", () => {
    expect(keys(stepRange(sel("2024-01-01", "2024-01-31"), "next"))).toEqual(["2024-02-01", "2024-02-29"]);
    expect(keys(stepRange(sel("2024-03-01", "2024-03-31"), "prev"))).toEqual(["2024-02-01", "2024-02-29"]);
    expect(keys(stepRange(sel("2023-01-01", "2023-12-31"), "next"))).toEqual(["2024-01-01", "2024-12-31"]);
    expect(keys(stepRange(sel("2024-01-03", "2024-01-05"), "prev"))).toEqual(["2023-12-31", "2024-01-02"]);
  });

  it("finds the month or year around a day, and the presets use it", () => {
    expect(keys(rangeAround(d("2024-02-14"), "month", 0, "prev"))).toEqual(["2024-02-01", "2024-02-29"]);
    expect(keys(rangeAround(d("2024-02-14"), "year", 0, "next"))).toEqual(["2024-01-01", "2024-12-31"]);
    expect(keys(rangeAround(d("2024-02-14"), "range", 3, "prev"))).toEqual(["2024-02-12", "2024-02-14"]);
    const s = sel("2024-02-10", "2024-02-14");
    expect(keys(presetRange("week", s, null))).toEqual(["2024-02-08", "2024-02-14"]);
    expect(keys(presetRange("month", s, null))).toEqual(["2024-02-01", "2024-02-29"]);
    expect(keys(presetRange("year", s, null))).toEqual(["2024-01-01", "2024-12-31"]);
    expect(presetRange("all", s, null)).toEqual(s);
  });

  it("labels whole months and years by name", () => {
    expect(selectionLabel(sel("2024-01-01", "2024-12-31"))).toBe("2024");
    expect(selectionLabel(sel("2024-03-04", "2024-03-10"))).toMatch(/· 7 days$/);
  });
});

describe("stepping up to today", () => {
  it("slides days, weeks and ranges back to end today, but lets months and years run past it", () => {
    const today = d("2024-03-12");
    expect(keys(nextRange(sel("2024-03-04", "2024-03-10"), today))).toEqual(["2024-03-06", "2024-03-12"]);
    expect(keys(nextRange(sel("2024-02-01", "2024-02-29"), today))).toEqual(["2024-03-01", "2024-03-31"]);
    expect(keys(clampToToday(sel("2024-03-12", "2024-03-14"), today))).toEqual(["2024-03-10", "2024-03-12"]);
    expect(keys(clampToToday(sel("2024-03-01", "2024-03-05"), today))).toEqual(["2024-03-01", "2024-03-05"]);
  });
});

describe("loading a selection", () => {
  it("covers its days in the viewer's timezone", () => {
    // Sydney is UTC+11 in January.
    expect(selectionRange(sel("2024-01-01", "2024-01-02"), "Australia/Sydney")).toEqual({
      from: Date.parse("2023-12-31T13:00:00Z"),
      to: Date.parse("2024-01-02T13:00:00Z"),
    });
  });

  it("cuts at calendar years for day lines, in more detail the shorter the span", () => {
    const chunks = yearChunks(sel("2023-12-30", "2024-01-02"), "UTC");
    expect(chunks).toEqual([
      { from: Date.parse("2023-12-30T00:00:00Z"), to: Date.parse("2024-01-01T00:00:00Z") },
      { from: Date.parse("2024-01-01T00:00:00Z"), to: Date.parse("2024-01-03T00:00:00Z") },
    ]);
    expect([spanLod(7), spanLod(8), spanLod(120), spanLod(121)]).toEqual(["hi", "mid", "mid", "lo"]);
  });
});
