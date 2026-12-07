import { describe, expect, it } from "vitest";
import { pickTrackColor, TRACK_COLORS } from "../src/constants";

describe("pickTrackColor", () => {
  it("takes the first colour nobody uses", () => {
    expect(pickTrackColor([])).toBe(TRACK_COLORS[0]);
    expect(pickTrackColor([TRACK_COLORS[0], TRACK_COLORS[2].toUpperCase()])).toBe(TRACK_COLORS[1]);
  });

  it("gives 16 tracks 16 different colours, then reuses the least used", () => {
    const used: string[] = [];
    for (let i = 0; i < TRACK_COLORS.length; i++) used.push(pickTrackColor(used));
    expect(new Set(used).size).toBe(TRACK_COLORS.length);
    expect(pickTrackColor([...used, TRACK_COLORS[0]])).toBe(TRACK_COLORS[1]);
  });

  it("ignores colours outside the palette", () => {
    expect(pickTrackColor(["#123456"])).toBe(TRACK_COLORS[0]);
  });
});
