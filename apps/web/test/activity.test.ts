import type { SegmentOut } from "@outside/shared";
import { describe, expect, it } from "vitest";
import { modeKey, modeLookup } from "../src/map/activity";
import { activityFeatures } from "../src/map/trackColor";

const seg = (o: Partial<SegmentOut> & Pick<SegmentOut, "startTs" | "endTs">): SegmentOut => ({
  id: String(o.startTs),
  trackId: "t",
  kind: "move",
  geom: null,
  mode: null,
  distanceM: null,
  placeName: null,
  source: "pipeline",
  ...o,
});

describe("activity colouring", () => {
  it("maps Google and pipeline modes onto one set", () => {
    expect(modeKey("in_passenger_vehicle")).toBe("vehicle");
    expect(modeKey("vehicle")).toBe("vehicle");
    expect(modeKey("IN_SUBWAY")).toBe("train");
    expect(modeKey("flying")).toBe("flight");
    expect(modeKey("in_bus")).toBe("bus");
    expect(modeKey("teleporting")).toBe("unknown");
    expect(modeKey(null)).toBe("unknown");
  });

  it("prefers Google's mode, falls back to processing's, and visits are still", () => {
    const at = modeLookup([
      seg({ startTs: 0, endTs: 100, mode: "walk" }),
      seg({ startTs: 50, endTs: 80, mode: "in_bus", source: "google" }),
      seg({ startTs: 100, endTs: 200, kind: "stay" }),
      seg({ startTs: 300, endTs: 400, mode: "unknown", source: "google" }),
      seg({ startTs: 300, endTs: 400, mode: "cycle" }),
    ]);
    expect(at(10)).toBe("walk");
    expect(at(60)).toBe("bus");
    expect(at(150)).toBe("still");
    expect(at(250)).toBe("unknown");
    expect(at(350)).toBe("cycle");
  });

  it("merges consecutive points of one mode into one line", () => {
    const pts = [0, 10, 20, 30, 40].map((ts, i) => ({
      ts,
      lat: 0,
      lon: i / 1000,
      acc: null,
      alt: null,
      spd: null,
      brg: null,
      src: null,
      batt: null,
    }));
    const fc = activityFeatures(
      pts,
      (ts) => (ts < 25 ? "walk" : "vehicle"),
      (m) => m,
    );
    expect(fc.features.map((f) => [f.properties!.mode, f.geometry.coordinates.length])).toEqual([
      ["walk", 3],
      ["vehicle", 3],
    ]);
  });
});
