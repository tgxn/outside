// Shared bits for workout files (GPX, TCX, FIT, Strava): sport names and activity stats.
import { distM } from "@outside/pipeline";
import type { IngestPoint } from "@outside/shared";
import type { NormalisedActivity } from "../types";

/** Sport names from the various formats → the activities.sport set (docs/04-data-model.md#activities). */
export function normaliseSport(raw: unknown): string {
  const s = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  if (s === "") return "other";
  const rules: [RegExp, string][] = [
    [/trail run|running|^run|jog|treadmill/, "run"],
    [/hik|mountaineer|trek/, "hike"],
    [/walk/, "walk"],
    [/e ?bike|e bik|mountain bik|cycl|bik|ride|ring|gravel|velomobile|handcycle/, "ride"],
    [/swim/, "swim"],
    [/ski|snowboard|backcountry/, "ski"],
    [/kayak|canoe|row|paddle|sup|surf|sail|boat/, "water"],
    [/drive|motor|car|vehicle/, "drive"],
    [/fly|flight|paraglid/, "fly"],
  ];
  for (const [re, sport] of rules) if (re.test(s)) return sport;
  return "other";
}

/** Activity totals from its points, for formats that don't carry a summary. */
export function activityFromPoints(
  points: IngestPoint[],
  base: Omit<NormalisedActivity, "startTs" | "endTs">,
): NormalisedActivity | null {
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  let dist = 0;
  let gain = 0;
  let moving = 0;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    const d = distM(a.lat, a.lon, b.lat, b.lon);
    const dt = (b.ts - a.ts) / 1000;
    dist += d;
    if (dt > 0 && dt < 600 && d / dt > 0.5) moving += dt;
    if (a.alt !== undefined && b.alt !== undefined && b.alt > a.alt) gain += b.alt - a.alt;
  }
  const startTs = sorted[0]!.ts;
  const endTs = sorted[sorted.length - 1]!.ts;
  const hr = sorted.map((p) => p.metrics?.hr).filter((v): v is number => v !== undefined);
  return {
    ...base,
    startTs,
    endTs,
    distanceM: base.distanceM ?? Math.round(dist),
    durationS: base.durationS ?? (endTs - startTs) / 1000,
    movingS: base.movingS ?? Math.round(moving),
    elevationGainM: base.elevationGainM ?? (sorted.some((p) => p.alt !== undefined) ? Math.round(gain) : null),
    stats: {
      ...(hr.length > 0
        ? { avgHr: Math.round(hr.reduce((s, v) => s + v, 0) / hr.length), maxHr: Math.max(...hr) }
        : {}),
      ...base.stats,
    },
  };
}

/** Keep only finite numeric metrics. */
export function metrics(m: Record<string, unknown>): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m)) {
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n === "number" && Number.isFinite(n)) out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What a workout parser returns: one activity and its points, plus anything else for a layer. */
export interface Workout {
  /** Stable per-device key, e.g. "fit:garmin:1234", "gpx:Garmin Connect". */
  sourceKey: string;
  sourceLabel: string;
  activity: NormalisedActivity | null;
  points: IngestPoint[];
}
