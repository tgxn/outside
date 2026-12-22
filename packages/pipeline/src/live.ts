// The live filter (docs/09-processing.md#live-filter): decides the live position from past
// points only, for the live map and Home Assistant. State is small and JSON-serialisable.
import { dist } from "./geo";

export interface LiveFix {
  ts: number;
  lat: number;
  lon: number;
  acc: number;
}

export interface LiveState {
  /** The current live position (its ts moves on while stationary). */
  last: LiveFix | null;
  /** A fix that failed the speed check, waiting for the next fix to confirm it. */
  cand: LiveFix | null;
}

export interface LiveParams {
  maxAccuracyM: number;
  maxSpeedMps: number;
  /** Fast fixes that carry on the same way (a flight) are confirmed up to this speed. */
  maxFlightSpeedMps: number;
  /** Fixes without accuracy count as this. */
  assumedAccuracyM: number;
}

export const LIVE_DEFAULTS = { maxAccuracyM: 50 } as const;

export type LiveDecision = "accepted" | "stationary" | "confirmed" | "candidate" | "rejected" | "old";

export interface LiveStep {
  state: LiveState;
  decision: LiveDecision;
}

/** Feed one fix (in time order). The live position is `state.last` afterwards. */
export function liveStep(
  state: LiveState,
  p: { ts: number; lat: number; lon: number; acc?: number | null },
  params: LiveParams,
): LiveStep {
  const fix: LiveFix = { ts: p.ts, lat: p.lat, lon: p.lon, acc: p.acc ?? params.assumedAccuracyM };
  const { last, cand } = state;
  if (last && fix.ts <= last.ts) return { state, decision: "old" };
  if (fix.acc > params.maxAccuracyM) return { state, decision: "rejected" };
  if (!last) return { state: { last: fix, cand: null }, decision: "accepted" };

  const d = dist(last, fix);
  const dt = Math.max((fix.ts - last.ts) / 1000, 1);
  if (d / dt > params.maxSpeedMps) {
    if (cand && fix.ts > cand.ts) {
      const dc = dist(cand, fix);
      const dtc = Math.max((fix.ts - cand.ts) / 1000, 1);
      // It agrees with the candidate, or carries on from it the same way, fast (a flight).
      const onward = dist(last, fix) > dist(last, cand) && dist(last, cand) + dc <= 1.2 * dist(last, fix);
      if (
        dc <= Math.max(cand.acc + fix.acc, 50) ||
        dc / dtc <= params.maxSpeedMps ||
        (onward && dc / dtc <= params.maxFlightSpeedMps)
      ) {
        return { state: { last: fix, cand: null }, decision: "confirmed" };
      }
    }
    return { state: { last, cand: fix }, decision: "candidate" };
  }
  // Stationary hysteresis: hold the position, move the time on (stops HA zone flapping).
  if (d <= Math.max(fix.acc, 30) && d / dt < 0.5) {
    return { state: { last: { ...last, ts: fix.ts }, cand: null }, decision: "stationary" };
  }
  return { state: { last: fix, cand: null }, decision: "accepted" };
}
