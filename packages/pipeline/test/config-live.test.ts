import { describe, expect, it } from "vitest";
import { normaliseConfig, presetForSource, presetStages, resolveConfig, toStored } from "../src/config";
import { anonymise } from "../src/fixture";
import { dist } from "../src/geo";
import { liveStep, type LiveState } from "../src/live";
import { pt, T0 } from "./helpers";

describe("config", () => {
  it("resolves a preset with stored overrides on top", () => {
    const r = resolveConfig({
      preset: "google-import",
      stages: [
        { id: "spike", enabled: false, params: {} },
        { id: "stay", enabled: true, params: { radiusM: 50, bogus: 1, minDurationS: "x" } },
        { id: "nope", enabled: false, params: {} },
      ],
    });
    expect(r.preset).toBe("google-import");
    expect(r.stages.accuracy.params.maxAccuracyM).toBe(250);
    expect(r.stages.accuracy.params.maxAccuracyBySource).toEqual({ cell: 1500 });
    expect(r.stages.spike.enabled).toBe(false);
    expect(r.stages.stay.params).toEqual({ radiusM: 50, minDurationS: 300, mergeGapS: 600, mergeDistM: 100 });
  });

  it("falls back to phone-good for unknown presets and stores only differences", () => {
    expect(resolveConfig({ preset: "?", stages: [] }).preset).toBe("phone-good");
    expect(toStored({ preset: "watch", stages: presetStages("watch") })).toEqual({ preset: "watch", stages: [] });
    const r = resolveConfig({ preset: "phone-good", stages: [] });
    r.stages.stay.params.radiusM = 40;
    r.stages.smooth.enabled = false;
    expect(toStored(r)).toEqual({
      preset: "phone-good",
      stages: [
        { id: "stay", enabled: true, params: { radiusM: 40 } },
        { id: "smooth", enabled: false, params: {} },
      ],
    });
  });

  it("picks a preset per source type", () => {
    expect(presetForSource("phone")).toBe("phone-good");
    expect(presetForSource("import")).toBe("google-import");
    expect(presetForSource("watch")).toBe("watch");
  });
});

describe("normaliseConfig", () => {
  it("keeps what's valid of untrusted input, in the stored form", () => {
    expect(normaliseConfig(null)).toBeNull();
    expect(normaliseConfig({ preset: "nope" })).toBeNull();
    expect(normaliseConfig({ preset: "phone-good" })).toEqual({ preset: "phone-good", stages: [] });
    const cfg = normaliseConfig({
      preset: "phone-good",
      stages: [null, "spike", { enabled: false }, { id: "spike", enabled: false }, { id: "nope", params: {} }],
    });
    expect(cfg).toEqual({ preset: "phone-good", stages: [{ id: "spike", enabled: false, params: {} }] });
  });
});

describe("live filter", () => {
  const params = { maxAccuracyM: 50, maxSpeedMps: 70, maxFlightSpeedMps: 300, assumedAccuracyM: 30 };
  const feed = (fixes: { ts: number; lat: number; lon: number; acc?: number | null }[]) => {
    let s: LiveState = { last: null, cand: null };
    const decisions: string[] = [];
    for (const f of fixes) {
      const r = liveStep(s, f, params);
      s = r.state;
      decisions.push(r.decision);
    }
    return { s, decisions };
  };

  it("rejects a glitch, then confirms a real jump", () => {
    const { decisions, s } = feed([
      pt(0, 0, T0),
      pt(200, 0, T0 + 20_000), // 10 m/s
      pt(20_000, 0, T0 + 30_000), // glitch: candidate
      pt(220, 0, T0 + 40_000), // back on track: accepted
      pt(50_000, 0, T0 + 50_000), // jump: candidate
      pt(50_050, 0, T0 + 60_000), // agrees with the candidate: confirmed
    ]);
    expect(decisions).toEqual(["accepted", "accepted", "candidate", "accepted", "candidate", "confirmed"]);
    expect(s.last?.ts).toBe(T0 + 60_000);
  });

  it("follows a flight: fast fixes that carry on the same way", () => {
    const fixes = [pt(0, 0, T0)];
    for (let i = 1; i <= 6; i++) fixes.push(pt(i * 2300, 0, T0 + i * 10_000)); // 230 m/s
    const { decisions, s } = feed(fixes);
    expect(decisions).not.toContain("rejected");
    expect(decisions.filter((d) => d === "confirmed").length).toBeGreaterThanOrEqual(2);
    expect(s.last?.ts).toBe(T0 + 60_000);
  });

  it("holds position while stationary, ignores old and inaccurate fixes", () => {
    const { decisions, s } = feed([
      pt(0, 0, T0),
      pt(10, 0, T0 + 60_000),
      pt(5, 5, T0 + 30_000),
      pt(300, 0, T0 + 120_000, { acc: 500 }),
    ]);
    expect(decisions).toEqual(["accepted", "stationary", "old", "rejected"]);
    expect(s.last?.ts).toBe(T0 + 60_000);
    expect(s.last?.lon).toBe(pt(0, 0, T0).lon);
  });
});

describe("anonymise", () => {
  it("keeps distances and relative times but not the place or date", () => {
    const pts = [pt(0, 0, T0), pt(1000, 0, T0 + 60_000), pt(1000, 2000, T0 + 120_000)];
    const { points } = anonymise(pts);
    expect(points[0]).toMatchObject({ lat: 45, lon: 10, ts: Date.UTC(2020, 0, 1) });
    for (let i = 1; i < pts.length; i++) {
      expect(dist(points[i - 1]!, points[i]!)).toBeCloseTo(dist(pts[i - 1]!, pts[i]!), -1);
      expect(points[i]!.ts - points[i - 1]!.ts).toBe(pts[i]!.ts - pts[i - 1]!.ts);
    }
  });
});
