import { describe, expect, it } from "vitest";
import { formatArea, formatBytes, formatDistance, formatDuration, formatKmh, humanize } from "../src/lib/format";

describe("format", () => {
  it("durations: seconds, minutes, hours and minutes, days", () => {
    expect(formatDuration(40_000)).toBe("40 s");
    expect(formatDuration(-40_000)).toBe("40 s");
    expect(formatDuration(25 * 60_000)).toBe("25 min");
    expect(formatDuration(2 * 3_600_000)).toBe("2 h");
    expect(formatDuration(125 * 60_000)).toBe("2 h 5 min");
    expect(formatDuration(3 * 86_400_000)).toBe("3 days");
  });

  it("distances, speeds, areas and sizes", () => {
    expect(formatDistance(850)).toBe("850 m");
    expect(formatDistance(1234)).toBe("1.2 km");
    expect(formatDistance(12_345)).toMatch(/^12 km$/);
    expect(formatKmh(12.345)).toBe("12.3 km/h");
    expect(formatArea(850)).toBe("850 m²");
    expect(formatArea(1_250_000)).toBe("1.25 km²");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(3.4 * 1024 ** 2)).toBe("3.4 MB");
    expect(formatBytes(20 * 1024 ** 3)).toBe("20 GB");
  });

  it("humanizes identifiers", () => {
    expect(humanize("in_passenger_vehicle")).toBe("In passenger vehicle");
  });
});
