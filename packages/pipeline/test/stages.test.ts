import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";
import { runPipeline } from "../src/run";
import type { RawPoint } from "../src/types";
import { pt, rng, T0, TrackBuilder, xy } from "./helpers";

const cfg = resolveConfig({ preset: "phone-good", stages: [] });
const flagsOf = (pts: RawPoint[], c = cfg) =>
  runPipeline(pts, c)
    .flags.map((f) => f.flag)
    .filter((f) => f !== "smoothed");

describe("filters", () => {
  it("drops invalid coordinates and timestamps far ahead of arrival", () => {
    const pts = [
      pt(0, 0, T0),
      { ts: T0 + 10_000, lat: 0, lon: 0 },
      pt(5, 0, T0 + 20_000, { receivedAt: T0 - 3 * 86_400_000 }),
    ];
    const r = runPipeline(pts, cfg);
    expect(r.flags.map((f) => f.flag)).toEqual(["invalid_coord", "bad_ts"]);
    expect(r.processed).toHaveLength(1);
  });

  it("gates accuracy, with a per-source limit and an assumed accuracy", () => {
    const pts = [
      pt(0, 0, T0, { acc: 150 }),
      pt(0, 0, T0 + 10_000, { acc: 800, src: "cell" }),
      pt(0, 0, T0 + 20_000, { acc: 1200, src: "cell" }),
      pt(0, 0, T0 + 30_000, { acc: null }),
    ];
    const r = runPipeline(pts, cfg);
    expect(r.flags.map((f) => [f.ts - T0, f.flag, f.detail?.limit])).toEqual([
      [0, "low_accuracy", 100],
      [20_000, "low_accuracy", 1000],
    ]);
    expect(r.processed.map((p) => p.acc)).toEqual([800, 30]);
  });

  it("removes a one-point spike from a drive", () => {
    const b = new TrackBuilder().go(3000, 0, 15).glitch(0, 1500).go(6000, 0, 15);
    expect(flagsOf(b.points)).toEqual(["spike"]);
  });

  it("removes a two-point excursion", () => {
    const b = new TrackBuilder().go(3000, 0, 15).glitch(0, 1500).glitch(20, 1500).go(6000, 0, 15);
    expect(flagsOf(b.points)).toEqual(["spike", "spike"]);
  });

  it("keeps a slow out-and-back walk (not a glitch)", () => {
    const b = new TrackBuilder().stay(600).go(250, 0, 1.3, 120).go(0, 0, 1.3, 120).stay(600, 30, 15, 2);
    expect(flagsOf(b.points)).not.toContain("spike");
  });

  it("drops an impossible jump but keeps a flight after a long gap", () => {
    const b = new TrackBuilder().go(2000, 0, 15).glitch(30_000, 0, 10).go(4000, 0, 15);
    // The isolated far point is caught by the spike or speed gate, never kept.
    const r = runPipeline(b.points, cfg);
    expect(r.flags.some((f) => f.flag === "spike" || f.flag === "impossible_speed")).toBe(true);
    expect(r.processed.every((p) => xy(p)[0] < 4100)).toBe(true);

    const f = new TrackBuilder()
      .stay(900)
      .gap(3 * 3600, 800_000, 0)
      .stay(900, 30, 15, 3);
    const rf = runPipeline(f.points, cfg);
    expect(rf.flags.filter((x) => x.flag === "gap_jump")).toHaveLength(1);
    expect(rf.processed).toHaveLength(f.points.length);
  });

  it("keeps a tracked flight: steady fast travel, not a jump", () => {
    // Taxi, then fixes every 10 s at 230 m/s for 150 km, then taxi and stand.
    const b = new TrackBuilder().stay(600).go(2000, 0, 10).go(150_000, 0, 230).go(152_000, 0, 10).stay(600, 30, 15, 2);
    const r = runPipeline(b.points, cfg);
    expect(r.flags.some((f) => f.flag === "impossible_speed")).toBe(false);
    expect(r.processed).toHaveLength(b.points.length);
    expect(r.segments.some((s) => s.kind === "move" && s.mode === "flight")).toBe(true);
  });

  it("accepts a jump the next two points confirm", () => {
    // A 19 km jump after a 60 s gap is too fast, but the next fixes continue from the new place.
    const b = new TrackBuilder().go(1000, 0, 10).gap(60, 20_000, 0).go(20_600, 0, 10);
    const r = runPipeline(
      b.points,
      resolveConfig({ preset: "phone-good", stages: [{ id: "spike", enabled: false, params: {} }] }),
    );
    expect(r.flags.find((f) => f.flag === "gap_jump")?.detail?.confirmed).toBe(true);
    expect(r.flags.some((f) => f.flag === "impossible_speed")).toBe(false);
  });

  it("honours overrides", () => {
    const b = new TrackBuilder().go(3000, 0, 15).glitch(0, 1500).go(6000, 0, 15);
    const g = b.points.find((p) => xy(p)[1] > 1000)!;
    const r = runPipeline(b.points, cfg, [{ fromTs: g.ts, toTs: g.ts, action: "include" }]);
    expect(r.flags.filter((f) => f.flag === "spike")).toHaveLength(0);
    const ex = runPipeline(b.points, cfg, [{ fromTs: T0, toTs: T0 + 60_000, action: "exclude" }]);
    expect(ex.flags.filter((f) => f.flag === "override_excluded")).toHaveLength(6);
  });
});

describe("stays, moves and modes", () => {
  const day = () =>
    new TrackBuilder()
      .stay(1800, 30, 20, 1)
      .go(1200, 0, 1.3) // walk
      .stay(1200, 30, 20, 2)
      .go(1200, 15_000, 15) // drive
      .stay(1800, 30, 20, 3);

  it("finds stays and the moves between them, with modes", () => {
    const r = runPipeline(day().points, cfg);
    expect(r.segments.map((s) => [s.kind, s.mode])).toEqual([
      ["stay", null],
      ["move", "walk"],
      ["stay", null],
      ["move", "vehicle"],
      ["stay", null],
    ]);
    const drive = r.segments[3]!;
    expect(drive.distanceM).toBeGreaterThan(14_000);
    expect(drive.distanceM).toBeLessThan(16_000);
  });

  it("collapses a stay to its centroid", () => {
    const r = runPipeline(day().points, cfg);
    const stay = r.segments[0]!;
    const [x, y] = xy({ lat: stay.lat!, lon: stay.lon! });
    expect(Math.hypot(x, y)).toBeLessThan(8);
    const inStay = r.processed.filter((p) => p.seg === 0);
    expect(inStay.every((p) => p.state === "stationary" && p.lat === stay.lat && p.lon === stay.lon)).toBe(true);
  });

  it("keeps a short loop between two visits to the same place", () => {
    // Home, an 8-minute walk 300 m out and back, home again: two visits and the walk, not one long visit.
    const b = new TrackBuilder().stay(900, 30, 10, 1).go(300, 0, 1.3).go(0, 0, 1.3).stay(900, 30, 10, 2);
    const r = runPipeline(b.points, cfg);
    expect(r.segments.map((s) => s.kind)).toEqual(["stay", "move", "stay"]);
    expect(Math.max(...r.processed.map((p) => xy(p)[0]))).toBeGreaterThan(250);
  });

  it("still merges a visit that GPS drift broke in two", () => {
    // Two fixes drift 90 m off (past the stay radius, within the merge distance), then it settles back.
    const b = new TrackBuilder().stay(900, 30, 5, 1).glitch(90, 0, 30).glitch(90, 0, 30).stay(900, 30, 5, 2);
    const r = runPipeline(b.points, cfg);
    expect(r.segments.map((s) => s.kind)).toEqual(["stay"]);
  });

  it("splits a move at a long gap that covers distance", () => {
    const b = new TrackBuilder().go(3000, 0, 15).gap(3600, 30_000, 0).go(33_000, 0, 15);
    const r = runPipeline(b.points, cfg);
    expect(r.segments.map((s) => s.kind)).toEqual(["move", "move"]);
  });

  it("uses the source's activity when it covers the move", () => {
    const b = new TrackBuilder().stay(900).go(8000, 0, 8, 10, { act: "in_bus", actConf: 80 }).stay(900, 30, 15, 2);
    const r = runPipeline(b.points, cfg);
    expect(r.segments[1]).toMatchObject({ kind: "move", mode: "bus" });
    const noAct = runPipeline(b.points, resolveConfig({ preset: "watch", stages: [] }));
    expect(noAct.segments[1]!.mode).toBe("cycle");
  });

  it("forces the mode on vehicle tracks", () => {
    const r = runPipeline(day().points, resolveConfig({ preset: "vehicle", stages: [] }));
    const modes = r.segments.filter((s) => s.kind === "move").map((s) => s.mode);
    expect(modes.length).toBeGreaterThanOrEqual(2);
    expect(modes.every((m) => m === "vehicle")).toBe(true);
  });
});

describe("the No filtering preset", () => {
  it("keeps every point where it was recorded, and still finds trips and modes", () => {
    const b = new TrackBuilder()
      .stay(900, 30, 20, 1)
      .glitch(3000, 0) // a spike that the filters would drop
      .go(3000, 0, 1.3, 10, { acc: 250 }) // poor accuracy, beyond the usual gate
      .stay(900, 30, 20, 2);
    const raw = b.points;
    const r = runPipeline(raw, resolveConfig({ preset: "none", stages: [] }));
    expect(r.processed).toHaveLength(raw.length);
    expect(r.processed.every((p, i) => p.lat === raw[i]!.lat && p.lon === raw[i]!.lon)).toBe(true);
    expect(r.segments.every((s) => s.kind === "move")).toBe(true);
    expect(r.segments.some((s) => s.mode !== null)).toBe(true);
  });
});

describe("modes from speed alone (no recorded activity)", () => {
  const between = (move: (b: TrackBuilder) => TrackBuilder) =>
    runPipeline(move(new TrackBuilder().stay(900)).stay(900, 30, 15, 2).points, cfg).segments.find(
      (s) => s.kind === "move",
    )!;

  /** Walk east at `mps` with a fix every `every` s, each fix off by up to `jitter` m. */
  const jittery = (b: TrackBuilder, s: number, mps: number, every: number, jitter: number, extra = {}) => {
    const r = rng(11);
    for (let e = every; e <= s; e += every) {
      b.t += every * 1000;
      b.points.push(pt(b.x + mps * e + (r() - 0.5) * 2 * jitter, (r() - 0.5) * 2 * jitter, b.t, { acc: 8, ...extra }));
    }
    b.x += mps * s;
    return b;
  };

  it("a walk with fixes every 2 s and GPS jitter is a walk, not a run", () => {
    expect(between((b) => jittery(b, 900, 1.3, 2, 6)).mode).toBe("walk");
  });

  it("trusts the phone's reported speed over jittery positions", () => {
    expect(between((b) => jittery(b, 900, 1.3, 2, 6, { spd: 1.3 })).mode).toBe("walk");
    expect(between((b) => b.go(4000, 0, 3, 5, { spd: 3 })).mode).toBe("run");
  });

  it("a walk after a long jump (the gap before it) isn't a flight", () => {
    const b = new TrackBuilder()
      .stay(900)
      .gap(3 * 3600, 400_000, 0)
      .stay(900, 30, 15, 3);
    const move = runPipeline(b.go(401_500, 0, 1.3).stay(900, 30, 15, 4).points, cfg).segments.filter(
      (s) => s.kind === "move",
    );
    expect(move.map((s) => s.mode)).not.toContain("flight");
  });

  it("stop-start: fast moments over a slow median are traffic, or cycling when they stay slow", () => {
    const stopStart = (mps: number) => (b: TrackBuilder) => {
      for (let i = 0; i < 12; i++) b.stay(60, 10, 0, i + 5).go(b.x + mps * 30, 0, mps, 5);
      return b;
    };
    expect(between(stopStart(15)).mode).toBe("vehicle");
    expect(between(stopStart(6)).mode).toBe("cycle");
  });
});

describe("smoothing", () => {
  it("pulls noisy moving fixes towards the true path", () => {
    const r0 = rng(7);
    const pts: RawPoint[] = [];
    for (let i = 0; i < 200; i++) pts.push(pt(i * 15, (r0() - 0.5) * 30, T0 + i * 1000, { acc: 10 }));
    const r = runPipeline(pts, cfg);
    const err = (ys: number[]) => ys.reduce((s, y) => s + Math.abs(y), 0) / ys.length;
    const before = err(pts.map((p) => xy(p)[1]));
    const after = err(r.processed.map((p) => xy(p)[1]));
    expect(after).toBeLessThan(before * 0.6);
  });
  it("keeps turns and loops within the max shift of where they were recorded", () => {
    // A right-angle turn and a 50 m-radius loop at 15 m/s with poor accuracy: the filter alone cuts both.
    const corner = new TrackBuilder().go(600, 0, 15, 2, { acc: 30 }).go(600, 600, 15, 2, { acc: 30 }).points;
    const loop: RawPoint[] = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * 2 * Math.PI;
      loop.push(
        pt(50 * Math.sin(a), 50 - 50 * Math.cos(a), T0 + i * 1000 * ((2 * Math.PI * 50) / 15 / 40), { acc: 20 }),
      );
    }
    const loose = resolveConfig({
      preset: "phone-good",
      stages: [{ id: "smooth", enabled: true, params: { maxShiftM: 100 } }],
    });
    const maxShift = (pts: RawPoint[], c = cfg) => {
      const byTs = new Map(pts.map((p) => [p.ts, xy(p)]));
      return Math.max(
        ...runPipeline(pts, c).processed.map((p) => {
          const [x0, y0] = byTs.get(p.ts)!;
          const [x, y] = xy(p);
          return Math.hypot(x - x0, y - y0);
        }),
      );
    };
    for (const pts of [corner, loop]) {
      expect(maxShift(pts, loose)).toBeGreaterThan(10);
      expect(maxShift(pts)).toBeLessThanOrEqual(10.01);
    }
  });
});

describe("chunked runs", () => {
  it("give the same segments as one pass", () => {
    const b = new TrackBuilder();
    for (let d = 0; d < 6; d++) {
      b.stay(6 * 3600, 60, 20, d + 1)
        .go(5000, 2000 * d, 12)
        .stay(3 * 3600, 60, 20, d + 10)
        .go(0, 0, 12);
    }
    const whole = runPipeline(b.points, cfg);
    const chunkMs = 26 * 3600_000;
    const padMs = 6 * 3600_000;
    const segs: typeof whole.segments = [];
    let processed = 0;
    let from = b.points[0]!.ts;
    for (let guard = 0; guard < 50; guard++) {
      const to = from + chunkMs;
      const input = b.points.filter((p) => p.ts >= from - padMs && p.ts < to + padMs);
      const r = runPipeline(input, cfg, [], { coreFrom: from, coreTo: to });
      segs.push(...r.segments);
      processed += r.processed.length;
      if (r.nextFrom === null) {
        if (b.points[b.points.length - 1]!.ts < to + padMs) break;
        from = to + 1;
      } else from = r.nextFrom;
    }
    const brief = (s: (typeof segs)[number]) => [s.kind, s.startTs, s.endTs, s.mode];
    expect(segs.map(brief)).toEqual(whole.segments.map(brief));
    expect(processed).toBe(whole.processed.length);
  });
});
