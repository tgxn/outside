// Stays (Li et al. 2008), moves between them, travel modes and Kalman smoothing.
import type { StageParams } from "../config";
import { dist, distM, enu, weightedMedian, weightedPercentile } from "../geo";
import type { Segment } from "../types";
import { type Flags, round1, type WorkPoint } from "./work";

interface StayRange {
  i0: number;
  i1: number;
  lat: number;
  lon: number;
}

function centroid(points: WorkPoint[], i0: number, i1: number): { lat: number; lon: number } {
  const lats: number[] = [];
  const lons: number[] = [];
  const w: number[] = [];
  for (let i = i0; i <= i1; i++) {
    const p = points[i]!;
    lats.push(p.lat);
    lons.push(p.lon);
    w.push(1 / Math.max(p.eacc, 5));
  }
  return { lat: weightedMedian(lats, w), lon: weightedMedian(lons, w) };
}

/**
 * Stay-point detection, then merging of stays that are close in time and space. Two stays merge only
 * when nothing between them went further than `mergeDistM` from the merged centre: GPS drift between two
 * halves of one stay merges, a quick walk round the block between two visits home doesn't.
 */
export function detectStays(points: WorkPoint[], params: StageParams["stay"]): StayRange[] {
  const { radiusM, minDurationS, mergeGapS, mergeDistM } = params;
  const found: StayRange[] = [];
  let i = 0;
  while (i < points.length) {
    const anchor = points[i]!;
    let j = i + 1;
    while (j < points.length && dist(anchor, points[j]!) <= radiusM) j++;
    const last = points[j - 1]!;
    if (j - 1 > i && last.ts - anchor.ts >= minDurationS * 1000) {
      found.push({ i0: i, i1: j - 1, ...centroid(points, i, j - 1) });
      i = j;
    } else {
      i++;
    }
  }
  const merged: StayRange[] = [];
  for (const s of found) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      points[s.i0]!.ts - points[prev.i1]!.ts < mergeGapS * 1000 &&
      distM(prev.lat, prev.lon, s.lat, s.lon) < mergeDistM
    ) {
      const both = { i0: prev.i0, i1: s.i1, ...centroid(points, prev.i0, s.i1) };
      if (stayedNear(points, prev.i1 + 1, s.i0 - 1, both, mergeDistM)) {
        merged[merged.length - 1] = both;
        continue;
      }
    }
    merged.push(s);
  }
  return merged;
}

/** Whether every point in [i0, i1] is within `maxM` of the centre (an empty range is). */
function stayedNear(
  points: WorkPoint[],
  i0: number,
  i1: number,
  centre: { lat: number; lon: number },
  maxM: number,
): boolean {
  for (let i = i0; i <= i1; i++) {
    const p = points[i]!;
    if (distM(centre.lat, centre.lon, p.lat, p.lon) > maxM) return false;
  }
  return true;
}

const emptySegment = (kind: Segment["kind"], startTs: number): Segment => ({
  kind,
  startTs,
  endTs: startTs,
  lat: null,
  lon: null,
  radiusM: null,
  mode: null,
  modeConfidence: null,
  distanceM: 0,
  pointCount: 0,
  stats: {},
});

/**
 * Stays plus the moves between them. A move splits where a gap is both long and covers distance.
 * Sets each point's state, segment index and (for stays) output position.
 */
export function buildSegments(points: WorkPoint[], stays: StayRange[], params: StageParams["segment"]): Segment[] {
  const segments: Segment[] = [];
  /** First and last point index of each segment. */
  const ends: [number, number][] = [];
  const isGap = (a: { ts: number; lat: number; lon: number }, b: { ts: number; lat: number; lon: number }) =>
    b.ts - a.ts > params.gapSplitS * 1000 && dist(a, b) > params.gapSplitMinDistM;

  const addMoves = (from: number, to: number) => {
    let cur: Segment | null = null;
    for (let i = from; i <= to; i++) {
      const p = points[i]!;
      const prev = i > from ? points[i - 1]! : null;
      if (!cur || (prev && isGap(prev, p))) {
        cur = emptySegment("move", p.ts);
        segments.push(cur);
        ends.push([i, i]);
      } else if (prev) {
        cur.distanceM += dist(prev, p);
      }
      cur.endTs = p.ts;
      cur.pointCount++;
      ends[ends.length - 1]![1] = i;
      p.state = "moving";
      p.seg = segments.length - 1;
    }
  };

  let cursor = 0;
  for (const s of stays) {
    if (s.i0 > cursor) addMoves(cursor, s.i0 - 1);
    const seg = emptySegment("stay", points[s.i0]!.ts);
    seg.endTs = points[s.i1]!.ts;
    seg.lat = s.lat;
    seg.lon = s.lon;
    let r = 0;
    for (let i = s.i0; i <= s.i1; i++) {
      const p = points[i]!;
      r = Math.max(r, distM(s.lat, s.lon, p.lat, p.lon));
      p.state = "stationary";
      p.seg = segments.length;
      p.outLat = s.lat;
      p.outLon = s.lon;
    }
    seg.radiusM = Math.round(r);
    seg.pointCount = s.i1 - s.i0 + 1;
    segments.push(seg);
    ends.push([s.i0, s.i1]);
    cursor = s.i1 + 1;
  }
  if (cursor < points.length) addMoves(cursor, points.length - 1);

  // Moves include the legs from and to adjacent stays (unless a gap split separates them).
  for (let k = 0; k < segments.length; k++) {
    const m = segments[k]!;
    if (m.kind !== "move") continue;
    const first = points[ends[k]![0]]!;
    const last = points[ends[k]![1]]!;
    const before = segments[k - 1];
    if (before?.kind === "stay") {
      const stayEnd = { lat: before.lat!, lon: before.lon!, ts: before.endTs };
      if (!isGap(stayEnd, first)) m.distanceM += dist(stayEnd, first);
    }
    const after = segments[k + 1];
    if (after?.kind === "stay") {
      const stayStart = { lat: after.lat!, lon: after.lon!, ts: after.startTs };
      if (!isGap(last, stayStart)) m.distanceM += dist(last, stayStart);
    }
  }
  for (const s of segments) s.distanceM = Math.round(s.distanceM);
  return segments;
}

/** Source activity labels (Google and Android activity recognition) → our modes. */
const ACTIVITY_MODE: Record<string, string> = {
  walking: "walk",
  on_foot: "walk",
  running: "run",
  on_bicycle: "cycle",
  cycling: "cycle",
  in_vehicle: "vehicle",
  in_road_vehicle: "vehicle",
  in_car: "vehicle",
  in_passenger_vehicle: "vehicle",
  in_four_wheeler_vehicle: "vehicle",
  in_two_wheeler_vehicle: "vehicle",
  driving: "vehicle",
  motorcycling: "vehicle",
  in_bus: "bus",
  in_rail_vehicle: "train",
  in_train: "train",
  in_subway: "train",
  in_tram: "train",
  flying: "flight",
  in_ferry: "boat",
  sailing: "boat",
};

/** Position-derived speeds are measured over at least this long, so GPS jitter between close fixes averages out. */
const SPEED_WINDOW_S = 15;
/** Use the device's reported (Doppler) speed when at least this share of a move's fixes have one. */
const REPORTED_SHARE = 0.7;
/** Cycling rarely holds more than this over a window; a slow-median move that peaks above it is traffic. */
const CYCLE_PEAK_MPS = 12;
/** A jump inside a move this long (with a fast enough average) makes it a flight. */
const FLIGHT_JUMP_M = 100_000;

/**
 * A move's speed samples, each weighted by the time it covers: the reported speed when most fixes
 * have one (far less noisy than positions), else the speed over windows of at least SPEED_WINDOW_S.
 */
function moveSpeeds(pts: WorkPoint[]): { speeds: number[]; weights: number[] } {
  const speeds: number[] = [];
  const weights: number[] = [];
  const reported = pts.filter((p) => p.spd !== null && p.spd !== undefined && p.spd >= 0).length;
  const useReported = reported >= 3 && reported >= REPORTED_SHARE * pts.length;
  let j = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const dtNext = (pts[i + 1]!.ts - p.ts) / 1000;
    if (dtNext <= 0) continue;
    const w = Math.min(dtNext, 600);
    if (useReported) {
      if (p.spd === null || p.spd === undefined || p.spd < 0) continue;
      speeds.push(p.spd);
      weights.push(w);
      continue;
    }
    // The first fix at least SPEED_WINDOW_S later (or the move's last fix).
    if (j <= i) j = i + 1;
    while (j < pts.length - 1 && (pts[j]!.ts - p.ts) / 1000 < SPEED_WINDOW_S) j++;
    const dt = (pts[j]!.ts - p.ts) / 1000;
    if (dt <= 0) continue;
    speeds.push(dist(p, pts[j]!) / dt);
    weights.push(w);
  }
  return { speeds, weights };
}

/** Label each move. Mutates `segments`. */
export function classifyModes(points: WorkPoint[], segments: Segment[], params: StageParams["mode"]): void {
  const byMove = new Map<number, WorkPoint[]>();
  for (const p of points) {
    if (p.state !== "moving") continue;
    let list = byMove.get(p.seg);
    if (!list) byMove.set(p.seg, (list = []));
    list.push(p);
  }
  for (const [k, pts] of byMove) {
    const seg = segments[k]!;
    if (params.forceMode) {
      seg.mode = params.forceMode;
      seg.modeConfidence = 1;
      continue;
    }
    const votes = new Map<string, number>();
    let labelled = 0;
    let total = 0;
    // The jump *into* a move (its first fix) is the gap before it, not part of it.
    let maxJump = 0;
    let pathM = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      if (i > 0) maxJump = Math.max(maxJump, p.jumpM ?? 0);
      const n = pts[i + 1];
      if (!n) break;
      const dt = (n.ts - p.ts) / 1000;
      if (dt <= 0) continue;
      pathM += dist(p, n);
      total += Math.min(dt, 300);
      if (params.useSourceActivity && p.act && (p.actConf ?? 100) >= params.minSourceConfidence) {
        const m = ACTIVITY_MODE[p.act];
        if (m) {
          const w = Math.min(dt, 300);
          votes.set(m, (votes.get(m) ?? 0) + w);
          labelled += w;
        }
      }
    }
    const { speeds, weights } = moveSpeeds(pts);
    const p50 = weightedPercentile(speeds, weights, 0.5);
    const p85 = weightedPercentile(speeds, weights, 0.85);
    const max = speeds.length ? Math.max(...speeds) : 0;
    const durS = pts.length > 1 ? (pts[pts.length - 1]!.ts - pts[0]!.ts) / 1000 : 0;
    const avg = durS > 0 ? pathM / durS : 0;
    seg.stats = { p50: round1(p50), p85: round1(p85), max: round1(max), avg: round1(avg) };
    // The source's activity decides when it covers at least 30% of the move's time.
    if (labelled > 0 && labelled >= 0.3 * total) {
      const [mode, w] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]!;
      seg.mode = mode;
      seg.modeConfidence = Math.round((w / labelled) * 100) / 100;
      seg.stats.source = "activity";
      continue;
    }
    if (speeds.length === 0) {
      seg.mode = null;
      seg.modeConfidence = null;
      continue;
    }
    // Median speed decides walk / run / cycle (GPS jitter inflates the peaks); the 85th percentile
    // catches vehicles, which spend part of a trip stopped at lights.
    let mode: string;
    let confidence = 0.5;
    if (p50 >= params.flightMinMps || (maxJump > FLIGHT_JUMP_M && avg >= params.flightMinMps / 2)) {
      mode = "flight";
      confidence = 0.7;
    } else if (p85 > params.cycleMaxMps) mode = "vehicle";
    else if (p50 > params.runMaxMps) mode = "cycle";
    else if (p50 > params.walkMaxMps) mode = p85 <= params.runMaxMps * 1.25 ? "run" : "cycle";
    else if (p85 <= params.runMaxMps) mode = "walk";
    else {
      // Slow median, fast moments: stop-start traffic, or cycling with stops when it never gets fast.
      mode = max <= CYCLE_PEAK_MPS ? "cycle" : "vehicle";
      confidence = 0.3;
    }
    seg.mode = mode;
    seg.modeConfidence = confidence;
    seg.stats.source = "speed";
  }
}

/**
 * Constant-velocity Kalman filter plus a Rauch–Tung–Striebel backward pass, per axis in local
 * metres, over each run of moving points (restarting at gaps). Measurement noise is the accuracy.
 * No point moves more than `maxShiftM` from where it was recorded, so turns and loops keep their shape
 * (a constant-velocity model cuts corners, more so where accuracy is poor).
 */
export function smooth(points: WorkPoint[], params: StageParams["smooth"], flags: Flags): void {
  const runs: WorkPoint[][] = [];
  let cur: WorkPoint[] = [];
  for (const p of points) {
    const prev = cur[cur.length - 1];
    if (p.state !== "moving" || (prev && (p.seg !== prev.seg || p.ts - prev.ts > params.resetGapS * 1000))) {
      if (cur.length) runs.push(cur);
      cur = [];
    }
    if (p.state === "moving") cur.push(p);
  }
  if (cur.length) runs.push(cur);

  const q2 = params.processNoise ** 2;
  for (const run of runs) {
    if (run.length < 3) continue;
    const frame = enu(run[0]!.lat, run[0]!.lon);
    const xy = run.map((p) => frame.toXY(p.lat, p.lon));
    const out = [0, 1].map((axis) =>
      rts(
        run,
        xy.map((v) => v[axis]!),
        q2,
      ),
    );
    for (let i = 0; i < run.length; i++) {
      const p = run[i]!;
      let dx = out[0]![i]! - xy[i]![0]!;
      let dy = out[1]![i]! - xy[i]![1]!;
      let moved = Math.hypot(dx, dy);
      if (moved > params.maxShiftM) {
        const f = params.maxShiftM / moved;
        dx *= f;
        dy *= f;
        moved = params.maxShiftM;
      }
      const [lat, lon] = frame.toLatLon(xy[i]![0]! + dx, xy[i]![1]! + dy);
      p.outLat = lat;
      p.outLon = lon;
      if (moved > 2) flags.push({ ts: p.ts, stage: "smooth", flag: "smoothed", detail: { m: round1(moved) } });
    }
  }
}

/** 1-D constant-velocity Kalman + RTS smoother. Returns smoothed positions. */
function rts(run: WorkPoint[], z: number[], q2: number): number[] {
  const n = run.length;
  // Filtered and predicted state (position, velocity) and covariance [a, b; b, d].
  const xf: [number, number][] = [];
  const Pf: [number, number, number][] = [];
  const xp: [number, number][] = [];
  const Pp: [number, number, number][] = [];
  const dts: number[] = [];
  let x: [number, number] = [z[0]!, 0];
  let P: [number, number, number] = [run[0]!.eacc ** 2, 0, 100];
  xf.push(x);
  Pf.push(P);
  xp.push(x);
  Pp.push(P);
  dts.push(0);
  for (let i = 1; i < n; i++) {
    const dt = Math.max((run[i]!.ts - run[i - 1]!.ts) / 1000, 0.001);
    dts.push(dt);
    // Predict: x = F x, P = F P Fᵀ + Q (white-noise acceleration).
    const px: [number, number] = [x[0] + dt * x[1], x[1]];
    const [a, b, d] = P;
    const pa = a + 2 * dt * b + dt * dt * d + (q2 * dt ** 4) / 4;
    const pb = b + dt * d + (q2 * dt ** 3) / 2;
    const pd = d + q2 * dt * dt;
    xp.push(px);
    Pp.push([pa, pb, pd]);
    // Update with the position measurement.
    const r = run[i]!.eacc ** 2;
    const s = pa + r;
    const k0 = pa / s;
    const k1 = pb / s;
    const y = z[i]! - px[0];
    x = [px[0] + k0 * y, px[1] + k1 * y];
    P = [(1 - k0) * pa, (1 - k0) * pb, pd - k1 * pb];
    xf.push(x);
    Pf.push(P);
  }
  // Backward pass.
  const xs: [number, number][] = new Array(n);
  xs[n - 1] = xf[n - 1]!;
  for (let i = n - 2; i >= 0; i--) {
    const dt = dts[i + 1]!;
    const [a, b, d] = Pf[i]!;
    // C = Pf Fᵀ Pp⁻¹
    const fa = a + dt * b; // (Pf Fᵀ)[0][0]
    const fb = b; // (Pf Fᵀ)[0][1]
    const fc = b + dt * d; // (Pf Fᵀ)[1][0]
    const fd = d; // (Pf Fᵀ)[1][1]
    const [pa, pb, pd] = Pp[i + 1]!;
    const det = pa * pd - pb * pb;
    if (Math.abs(det) < 1e-12) {
      xs[i] = xf[i]!;
      continue;
    }
    const ia = pd / det;
    const ib = -pb / det;
    const id = pa / det;
    const c00 = fa * ia + fb * ib;
    const c01 = fa * ib + fb * id;
    const c10 = fc * ia + fd * ib;
    const c11 = fc * ib + fd * id;
    const dx0 = xs[i + 1]![0] - xp[i + 1]![0];
    const dx1 = xs[i + 1]![1] - xp[i + 1]![1];
    xs[i] = [xf[i]![0] + c00 * dx0 + c01 * dx1, xf[i]![1] + c10 * dx0 + c11 * dx1];
  }
  return xs.map((v) => v[0]);
}
