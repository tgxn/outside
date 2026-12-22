// The gates: overrides, sanity, accuracy, spike and speed. Each returns the points it keeps and
// appends a flag (with the numbers behind it) for every point it drops or annotates.
import type { StageParams } from "../config";
import { dist } from "../geo";
import type { Override } from "../types";
import { type Flags, round1, type WorkPoint } from "./work";

export function applyOverrides(points: WorkPoint[], overrides: readonly Override[], flags: Flags): WorkPoint[] {
  if (overrides.length === 0) return points;
  const inside = (ts: number, action: Override["action"]) =>
    overrides.some((o) => o.action === action && ts >= o.fromTs && ts <= o.toTs);
  const out: WorkPoint[] = [];
  for (const p of points) {
    if (inside(p.ts, "exclude")) {
      flags.push({ ts: p.ts, stage: "overrides", flag: "override_excluded" });
      continue;
    }
    if (inside(p.ts, "include")) p.protect = true;
    out.push(p);
  }
  return out;
}

export function sanity(points: WorkPoint[], params: StageParams["sanity"], flags: Flags): WorkPoint[] {
  const out: WorkPoint[] = [];
  for (const p of points) {
    const badCoord =
      !Number.isFinite(p.lat) ||
      !Number.isFinite(p.lon) ||
      Math.abs(p.lat) > 90 ||
      Math.abs(p.lon) > 180 ||
      (p.lat === 0 && p.lon === 0);
    if (badCoord) {
      flags.push({ ts: p.ts, stage: "sanity", flag: "invalid_coord", detail: { lat: p.lat, lon: p.lon } });
      continue;
    }
    if (typeof p.receivedAt === "number" && p.ts - p.receivedAt > params.maxFutureS * 1000) {
      flags.push({
        ts: p.ts,
        stage: "sanity",
        flag: "bad_ts",
        detail: { aheadS: Math.round((p.ts - p.receivedAt) / 1000), limit: params.maxFutureS },
      });
      continue;
    }
    out.push(p);
  }
  return out;
}

export function accuracy(points: WorkPoint[], params: StageParams["accuracy"], flags: Flags): WorkPoint[] {
  const out: WorkPoint[] = [];
  for (const p of points) {
    const limit = (p.src ? params.maxAccuracyBySource[p.src] : undefined) ?? params.maxAccuracyM;
    if (!p.protect && p.eacc > limit) {
      flags.push({ ts: p.ts, stage: "accuracy", flag: "low_accuracy", detail: { accuracy: round1(p.eacc), limit } });
      continue;
    }
    out.push(p);
  }
  return out;
}

const secs = (a: WorkPoint, b: WorkPoint) => (b.ts - a.ts) / 1000;

/**
 * Out-and-back glitches. B is a spike between kept neighbours A and C when both legs are long,
 * fast, and far longer than the direct path: d(A,B) + d(B,C) > ratio × max(d(A,C), accA + accC).
 * Two-point excursions (B1, B2 close together, far from A and C) are tested the same way.
 * Repeats until nothing changes.
 */
export function spike(points: WorkPoint[], params: StageParams["spike"], flags: Flags): WorkPoint[] {
  const { minLegM, detourRatio, maxGapS, minSpeedMps } = params;
  let cur = points;
  for (let pass = 0; pass < 6; pass++) {
    if (cur.length < 3) return cur;
    const out: WorkPoint[] = [cur[0]!];
    let changed = false;
    let j = 1;
    while (j < cur.length - 1) {
      const a = out[out.length - 1]!;
      const b = cur[j]!;
      const c = cur[j + 1]!;
      if (!b.protect && secs(a, b) <= maxGapS && secs(b, c) <= maxGapS) {
        const dAB = dist(a, b);
        const dBC = dist(b, c);
        const dAC = dist(a, c);
        const v = Math.max(dAB / Math.max(secs(a, b), 1), dBC / Math.max(secs(b, c), 1));
        if (
          dAB > minLegM &&
          dBC > minLegM &&
          v >= minSpeedMps &&
          dAB + dBC > detourRatio * Math.max(dAC, a.eacc + c.eacc)
        ) {
          flags.push({
            ts: b.ts,
            stage: "spike",
            flag: "spike",
            detail: { dAB: Math.round(dAB), dBC: Math.round(dBC), dAC: Math.round(dAC), speed: round1(v) },
          });
          changed = true;
          j += 1;
          continue;
        }
      }
      // Two-point excursion: A → B1 ≈ B2 → C.
      const d = cur[j + 2];
      if (d && !b.protect && !c.protect && secs(a, b) <= maxGapS && secs(b, c) <= maxGapS && secs(c, d) <= maxGapS) {
        const dOut = dist(a, b);
        const dIn = dist(b, c);
        const dBack = dist(c, d);
        const dAD = dist(a, d);
        const v = Math.max(dOut / Math.max(secs(a, b), 1), dBack / Math.max(secs(c, d), 1));
        if (
          dOut > minLegM &&
          dBack > minLegM &&
          dIn < Math.min(dOut, dBack) / 2 &&
          v >= minSpeedMps &&
          dOut + dIn + dBack > detourRatio * Math.max(dAD, a.eacc + d.eacc)
        ) {
          for (const p of [b, c]) {
            flags.push({
              ts: p.ts,
              stage: "spike",
              flag: "spike",
              detail: {
                dOut: Math.round(dOut),
                dBack: Math.round(dBack),
                dAD: Math.round(dAD),
                speed: round1(v),
                pair: true,
              },
            });
          }
          changed = true;
          j += 2;
          continue;
        }
      }
      out.push(b);
      j += 1;
    }
    while (j < cur.length) out.push(cur[j++]!);
    cur = out;
    if (!changed) break;
  }
  return cur;
}

/** How much longer than the straight line a path through a fix may be and still count as going one way. */
const TRAVEL_STRAIGHTNESS = 1.2;

/**
 * Implied speed from the last kept point. Too fast → dropped (a GPS jump while standing still), unless:
 * - it's steady fast travel (a flight, a fast train): the next fix carries on from it, fast and the same
 *   way, or (the last fix of a run) it carries on from a run already let through;
 * - it follows a long gap at a plausible flight speed;
 * - the next two points agree with it (a real jump after a gap).
 */
export function speed(points: WorkPoint[], params: StageParams["speed"], flags: Flags): WorkPoint[] {
  const { maxSpeedMps, flightGapS, maxFlightSpeedMps } = params;
  const out: WorkPoint[] = [];
  const v = (a: WorkPoint, b: WorkPoint) => dist(a, b) / Math.max(secs(a, b), 1);
  /** a → b → c goes one way: no detour, and c is further on than b. */
  const onward = (a: WorkPoint, b: WorkPoint, c: WorkPoint) => {
    const ac = dist(a, c);
    return ac > dist(a, b) && dist(a, b) + dist(b, c) <= TRAVEL_STRAIGHTNESS * ac;
  };
  /** The last kept point was let through as fast travel. */
  let travelling = false;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const last = out[out.length - 1];
    if (!last || p.protect) {
      out.push(p);
      travelling = false;
      continue;
    }
    const dt = secs(last, p);
    const d = dist(last, p);
    const s = d / Math.max(dt, 1);
    if (s <= maxSpeedMps) {
      out.push(p);
      travelling = false;
      continue;
    }
    const n = points[i + 1];
    const before = out[out.length - 2];
    const travel =
      s <= maxFlightSpeedMps &&
      ((n !== undefined && v(p, n) > maxSpeedMps / 2 && v(p, n) <= maxFlightSpeedMps && onward(last, p, n)) ||
        (travelling && before !== undefined && onward(before, last, p)));
    if (travel) {
      out.push(p);
      travelling = true;
      continue;
    }
    travelling = false;
    const detail = { speed: round1(s), limit: maxSpeedMps, d: Math.round(d), dt: Math.round(dt) };
    if (dt > flightGapS && s < maxFlightSpeedMps) {
      p.jumpM = d;
      flags.push({ ts: p.ts, stage: "speed", flag: "gap_jump", detail });
      out.push(p);
      continue;
    }
    const n1 = points[i + 1];
    const n2 = points[i + 2];
    if (n1 && n2 && v(p, n1) <= maxSpeedMps && v(n1, n2) <= maxSpeedMps && v(last, n1) > maxSpeedMps) {
      p.jumpM = d;
      flags.push({ ts: p.ts, stage: "speed", flag: "gap_jump", detail: { ...detail, confirmed: true } });
      out.push(p);
      continue;
    }
    flags.push({ ts: p.ts, stage: "speed", flag: "impossible_speed", detail });
  }
  return out;
}
