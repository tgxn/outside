// Colouring tracks by activity: each stretch takes the travel mode of the visit or trip it falls in.
// Google Timeline's own modes win (they come from the phone's activity recognition); otherwise the
// mode processing found from speed (and the point's activity, where recorded).
import type { SegmentOut } from "@outside/shared";
import { NEUTRAL_GREY, NO_DATA_COLOR } from "../lib/colors";

export interface ModeInfo {
  key: string;
  label: string;
  color: string;
}

export const MODES: ModeInfo[] = [
  { key: "still", label: "At a place", color: NEUTRAL_GREY },
  { key: "walk", label: "Walking", color: "#2f9e44" },
  { key: "run", label: "Running", color: "#94d82d" },
  { key: "cycle", label: "Cycling", color: "#0c8599" },
  { key: "vehicle", label: "Driving", color: "#f08c00" },
  { key: "bus", label: "Bus", color: "#e8590c" },
  { key: "train", label: "Train & tram", color: "#7048e8" },
  { key: "boat", label: "Boat", color: "#1c7ed6" },
  { key: "flight", label: "Flying", color: "#e03131" },
  { key: "unknown", label: "Unknown", color: NO_DATA_COLOR },
];
const BY_KEY = new Map(MODES.map((m) => [m.key, m]));
export const modeInfo = (key: string): ModeInfo => BY_KEY.get(key) ?? BY_KEY.get("unknown")!;

/** Google Timeline activity types and the pipeline's modes, onto the keys above. */
const ALIASES: Record<string, string> = {
  walk: "walk",
  walking: "walk",
  on_foot: "walk",
  hiking: "walk",
  run: "run",
  running: "run",
  cycle: "cycle",
  cycling: "cycle",
  on_bicycle: "cycle",
  vehicle: "vehicle",
  in_vehicle: "vehicle",
  in_passenger_vehicle: "vehicle",
  in_road_vehicle: "vehicle",
  in_car: "vehicle",
  driving: "vehicle",
  motorcycling: "vehicle",
  in_taxi: "vehicle",
  in_bus: "bus",
  bus: "bus",
  train: "train",
  in_train: "train",
  in_rail_vehicle: "train",
  in_subway: "train",
  in_tram: "train",
  in_gondola_lift: "train",
  in_cable_car: "train",
  in_ferry: "boat",
  boating: "boat",
  sailing: "boat",
  flight: "flight",
  flying: "flight",
  still: "still",
};

export function modeKey(raw: string | null | undefined): string {
  if (!raw) return "unknown";
  return ALIASES[raw.toLowerCase()] ?? "unknown";
}

/** A segment's mode key: visits are "still". */
export const segmentMode = (s: SegmentOut): string => (s.kind === "stay" ? "still" : modeKey(s.mode));

/**
 * `ts → mode key` over a track's visits and trips: imported ones first (Google Timeline), then the
 * ones processing found; "unknown" when no segment covers the time.
 */
export function modeLookup(segments: SegmentOut[]): (ts: number) => string {
  const tiers = [segments.filter((s) => s.source !== "pipeline"), segments.filter((s) => s.source === "pipeline")].map(
    (list) => [...list].sort((a, b) => a.startTs - b.startTs),
  );
  const find = (list: SegmentOut[], ts: number): SegmentOut | null => {
    // The last segment starting at or before ts.
    let lo = 0;
    let hi = list.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.startTs <= ts) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    // Segments rarely overlap; look back a few in case a long one started earlier.
    for (let i = at; i >= 0 && i > at - 4; i--) if (list[i]!.endTs >= ts) return list[i]!;
    return null;
  };
  return (ts) => {
    for (const list of tiers) {
      const s = find(list, ts);
      if (s) {
        const k = segmentMode(s);
        // An imported trip without a mode shouldn't hide what processing found.
        if (k !== "unknown") return k;
      }
    }
    return "unknown";
  };
}
