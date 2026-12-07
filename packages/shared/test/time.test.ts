import { describe, expect, it } from "vitest";
import { addDays, dayKey, dayRange, isValidTimeZone, tzOffsetMs } from "../src/time";

const H = 3_600_000;

describe("time helpers", () => {
  it("computes timezone offsets including DST", () => {
    // Sydney: AEST (+10) in July, AEDT (+11) in January.
    expect(tzOffsetMs(Date.UTC(2024, 6, 1), "Australia/Sydney")).toBe(10 * H);
    expect(tzOffsetMs(Date.UTC(2024, 0, 1), "Australia/Sydney")).toBe(11 * H);
    expect(tzOffsetMs(Date.UTC(2024, 0, 1), "UTC")).toBe(0);
  });

  it("returns local-day ranges", () => {
    const r = dayRange("2024-07-01", "Australia/Sydney");
    expect(r.from).toBe(Date.UTC(2024, 5, 30, 14));
    expect(r.to - r.from).toBe(24 * H);
  });

  it("handles DST transition days (23h / 25h)", () => {
    // Sydney DST starts 2024-10-06 (clocks forward), ends 2024-04-07 (clocks back).
    const start = dayRange("2024-10-06", "Australia/Sydney");
    expect(start.to - start.from).toBe(23 * H);
    const end = dayRange("2024-04-07", "Australia/Sydney");
    expect(end.to - end.from).toBe(25 * H);
  });

  it("formats day keys in a timezone", () => {
    const t = Date.UTC(2024, 5, 30, 15); // 01:00 on 1 July in Sydney
    expect(dayKey(t, "Australia/Sydney")).toBe("2024-07-01");
    expect(dayKey(t, "UTC")).toBe("2024-06-30");
  });

  it("adds days across month/year boundaries", () => {
    expect(addDays("2024-12-31", 1)).toBe("2025-01-01");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
  });

  it("validates timezones", () => {
    expect(isValidTimeZone("Australia/Sydney")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
  });
});
