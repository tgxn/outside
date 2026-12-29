// Shared bits for workout files (GPX, TCX, FIT, Strava): sport names, activity stats, sensor values.
import { distM } from "@outside/pipeline";
import { type DeviceReading, type HealthMetric, type HealthRecordData, type IngestPoint } from "@outside/shared";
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

/** One moment's heart rate, cadence and power, wherever it was measured (a position isn't needed). */
export type SensorSample = { ts: number } & Partial<Record<HealthMetric, number>>;

const hrStats = (samples: SensorSample[]): Record<string, number> => {
  const hr = samples.map((s) => s.hr).filter((v): v is number => v !== undefined);
  if (hr.length === 0) return {};
  return { avgHr: Math.round(hr.reduce((s, v) => s + v, 0) / hr.length), maxHr: hr.reduce((a, b) => Math.max(a, b)) };
};

/** What an activity is stored under when its file gives no id of its own. */
export const activityKey = (a: Pick<NormalisedActivity, "externalId" | "sport" | "startTs">): string =>
  a.externalId ?? `${a.sport}:${a.startTs}`;

/** A series per metric. `externalId` is the workout's, so importing its file again finds them. */
export function healthSeries(samples: SensorSample[], externalId: string): HealthRecordData[] {
  const sorted = [...samples].sort((a, b) => a.ts - b.ts);
  const out: HealthRecordData[] = [];
  for (const metric of ["hr", "cad", "power"] as const) {
    const has = sorted.filter((s) => s[metric] !== undefined);
    if (has.length === 0) continue;
    const startTs = has[0]!.ts;
    out.push({
      metric,
      externalId,
      startTs,
      endTs: has[has.length - 1]!.ts,
      offsetsMs: has.map((s) => s.ts - startTs),
      values: has.map((s) => s[metric]!),
    });
  }
  return out;
}

/** Activity totals from its points, for formats that don't carry a summary. */
export function activityFromPoints(
  points: IngestPoint[],
  base: Omit<NormalisedActivity, "startTs" | "endTs">,
  samples: SensorSample[] = [],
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
  return {
    ...base,
    startTs,
    endTs,
    distanceM: base.distanceM ?? Math.round(dist),
    durationS: base.durationS ?? (endTs - startTs) / 1000,
    movingS: base.movingS ?? Math.round(moving),
    elevationGainM: base.elevationGainM ?? (sorted.some((p) => p.alt !== undefined) ? Math.round(gain) : null),
    stats: { ...hrStats(samples), ...base.stats },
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
  /** Heart rate, cadence and power, from every record with a time. */
  samples: SensorSample[];
  /** Temperature and distance from records without a position (the rest are on their points). */
  readings: DeviceReading[];
}
