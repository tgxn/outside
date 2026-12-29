import { DROP_FLAGS, type FlagId } from "@outside/pipeline";
import { NEUTRAL_GREY } from "../lib/colors";

/** Point categories in the editor: a flag, or kept (moving / in a stay). */
export type PointKind = FlagId | "kept" | "stationary";

export const KIND_INFO: Record<PointKind, { label: string; color: string }> = {
  kept: { label: "Kept", color: "#495057" },
  stationary: { label: "Kept (in a stay)", color: NEUTRAL_GREY },
  gap_jump: { label: "Gap jump (kept)", color: "#1c7ed6" },
  smoothed: { label: "Smoothed", color: "#495057" },
  low_accuracy: { label: "Low accuracy", color: "#f08c00" },
  spike: { label: "Spike", color: "#e03131" },
  impossible_speed: { label: "Impossible speed", color: "#c2255c" },
  invalid_coord: { label: "Invalid coordinate", color: "#212529" },
  bad_ts: { label: "Bad timestamp", color: "#212529" },
  override_excluded: { label: "Excluded (override)", color: "#9c36b5" },
};

/** The flag that decides how a point is drawn: a dropping flag first, then a gap jump. */
export function kindByTs(
  flags: readonly { ts: number; flag: string }[],
  stationary: ReadonlySet<number>,
): Map<number, PointKind> {
  const out = new Map<number, PointKind>();
  for (const f of flags) {
    const flag = f.flag as FlagId;
    if (DROP_FLAGS.has(flag)) out.set(f.ts, flag);
    else if (flag === "gap_jump" && !out.has(f.ts)) out.set(f.ts, flag);
  }
  for (const ts of stationary) if (!out.has(ts)) out.set(ts, "stationary");
  return out;
}

/** Counts per category (for the diff table). */
export function countKinds(kinds: Map<number, PointKind>, total: number): Partial<Record<PointKind, number>> {
  const out: Partial<Record<PointKind, number>> = {};
  for (const k of kinds.values()) out[k] = (out[k] ?? 0) + 1;
  out.kept = total - kinds.size;
  return out;
}
