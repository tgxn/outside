import { describe, expect, it } from "vitest";
import {
  dayKeyOf,
  dayNum,
  fromLocalInput,
  presetRange,
  rangeAround,
  rangeUnit,
  selectionLabel,
  stepRange,
  toLocalInput,
} from "../src/lib/days";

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

describe("datetime-local values in a timezone", () => {
  it("round-trips, including across a daylight-saving change", () => {
    // Sydney leaves daylight saving at 03:00 on 7 April 2024 (back to 02:00).
    const tz = "Australia/Sydney";
    const before = Date.parse("2024-04-06T14:30:00Z"); // 01:30 AEDT
    const after = Date.parse("2024-04-06T17:30:00Z"); // 03:30 AEST
    expect(toLocalInput(before, tz)).toBe("2024-04-07T01:30");
    expect(toLocalInput(after, tz)).toBe("2024-04-07T03:30");
    expect(fromLocalInput("2024-04-07T01:30", tz)).toBe(before);
    expect(fromLocalInput("2024-04-07T03:30", tz)).toBe(after);
    expect(fromLocalInput("7/4/2024", tz)).toBeNull();
  });
});
