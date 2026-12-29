// Stage parameters, presets and config resolution (docs/09-processing.md#per-track-config).
// A stored ProcessingConfig holds a preset id plus only the stages/params that differ from it,
// so preset improvements reach every track that hasn't changed that value.
import type { ProcessingConfig, ProcessingStageConfig, TrackSourceType } from "@outside/shared/types";
import { STAGE_ORDER, type StageId } from "./types";

export interface StageParams {
  sanity: { maxFutureS: number };
  accuracy: { maxAccuracyM: number; maxAccuracyBySource: Record<string, number>; assumedAccuracyM: number };
  spike: { minLegM: number; detourRatio: number; maxGapS: number; minSpeedMps: number };
  speed: { maxSpeedMps: number; flightGapS: number; maxFlightSpeedMps: number };
  stay: { radiusM: number; minDurationS: number; mergeGapS: number; mergeDistM: number };
  segment: { gapSplitS: number; gapSplitMinDistM: number };
  mode: {
    walkMaxMps: number;
    runMaxMps: number;
    cycleMaxMps: number;
    flightMinMps: number;
    useSourceActivity: boolean;
    minSourceConfidence: number;
    /** Non-empty: every move gets this mode (e.g. "vehicle" for car trackers). */
    forceMode: string;
  };
  smooth: { processNoise: number; resetGapS: number; maxShiftM: number };
}

export type ResolvedStages = { [K in StageId]: { enabled: boolean; params: StageParams[K] } };

export interface ResolvedConfig {
  preset: PresetId;
  stages: ResolvedStages;
}

const BASE: ResolvedStages = {
  sanity: { enabled: true, params: { maxFutureS: 86_400 } },
  accuracy: {
    enabled: true,
    params: { maxAccuracyM: 100, maxAccuracyBySource: { cell: 1000 }, assumedAccuracyM: 30 },
  },
  spike: { enabled: true, params: { minLegM: 200, detourRatio: 4, maxGapS: 600, minSpeedMps: 5 } },
  speed: { enabled: true, params: { maxSpeedMps: 70, flightGapS: 1200, maxFlightSpeedMps: 300 } },
  stay: { enabled: true, params: { radiusM: 75, minDurationS: 300, mergeGapS: 600, mergeDistM: 100 } },
  segment: { enabled: true, params: { gapSplitS: 1800, gapSplitMinDistM: 2000 } },
  mode: {
    enabled: true,
    params: {
      walkMaxMps: 2.2,
      runMaxMps: 4.5,
      cycleMaxMps: 9,
      flightMinMps: 60,
      useSourceActivity: true,
      minSourceConfidence: 60,
      forceMode: "",
    },
  },
  smooth: { enabled: true, params: { processNoise: 1.5, resetGapS: 120, maxShiftM: 10 } },
};

type StagePatch = { [K in StageId]?: { enabled?: boolean; params?: Partial<StageParams[K]> } };

export const PRESET_IDS = [
  "phone-good",
  "phone-noisy",
  "google-import",
  "owntracks-import",
  "vehicle",
  "watch",
  "none",
] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export interface PresetInfo {
  id: PresetId;
  label: string;
  description: string;
}

const PRESETS: Record<PresetId, PresetInfo & { patch: StagePatch }> = {
  "phone-good": {
    id: "phone-good",
    label: "Phone (good GPS)",
    description: "Modern phone running the Outside tracker. Accuracy gate 100 m.",
    patch: {},
  },
  "phone-noisy": {
    id: "phone-noisy",
    label: "Phone (noisy)",
    description: "Cheap or older phones. Accuracy gate 60 m and a stricter spike filter.",
    patch: { accuracy: { params: { maxAccuracyM: 60 } }, spike: { params: { detourRatio: 3 } } },
  },
  "google-import": {
    id: "google-import",
    label: "Google import",
    description: "Google Records / Timeline. Wi-Fi and cell fixes are common: accuracy gate 250 m, cell up to 1500 m.",
    patch: {
      accuracy: { params: { maxAccuracyM: 250, maxAccuracyBySource: { cell: 1500 } } },
      mode: { params: { useSourceActivity: true } },
    },
  },
  "owntracks-import": {
    id: "owntracks-import",
    label: "OwnTracks import",
    description: "OwnTracks history. Like a good phone; fixes without accuracy count as 30 m.",
    patch: {},
  },
  vehicle: {
    id: "vehicle",
    label: "Vehicle",
    description: "Car trackers. Tight stays, every move is a vehicle trip.",
    patch: { stay: { params: { radiusM: 30 } }, mode: { params: { forceMode: "vehicle" } } },
  },
  watch: {
    id: "watch",
    label: "Watch / workout files",
    description: "GPX, FIT and TCX. Accuracy is often missing, so the accuracy gate is off.",
    patch: { accuracy: { enabled: false }, mode: { params: { useSourceActivity: false } } },
  },
  none: {
    id: "none",
    label: "No filtering",
    description:
      "Every point as recorded: no accuracy, spike or speed filters, no stays (which pull points onto one spot) and no smoothing. Only impossible coordinates and timestamps are dropped. Trips and their modes are still found.",
    patch: {
      accuracy: { enabled: false },
      spike: { enabled: false },
      speed: { enabled: false },
      stay: { enabled: false },
      smooth: { enabled: false },
    },
  },
};

export const PRESETS_INFO: readonly PresetInfo[] = PRESET_IDS.map((id) => {
  const { patch: _patch, ...info } = PRESETS[id];
  return info;
});

export const isPresetId = (v: unknown): v is PresetId => typeof v === "string" && v in PRESETS;

/** The preset a new track starts with. */
export function presetForSource(sourceType: TrackSourceType): PresetId {
  switch (sourceType) {
    case "phone":
      return "phone-good";
    case "import":
      return "google-import";
    case "watch":
      return "watch";
  }
}

export const defaultProcessing = (preset: PresetId): ProcessingConfig => ({ preset, stages: [] });

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Overlay `patch` onto `base`, keeping only values of the same type as the default. */
function mergeParams<T extends object>(base: T, patch: unknown): T {
  if (!isPlainObject(patch)) return base;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, def] of Object.entries(base)) {
    const v = patch[k];
    if (v === undefined) continue;
    if (typeof def === "number" && typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof def === "boolean" && typeof v === "boolean") out[k] = v;
    else if (typeof def === "string" && typeof v === "string") out[k] = v;
    else if (isPlainObject(def) && isPlainObject(v)) {
      out[k] = Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n === "number" && Number.isFinite(n)));
    }
  }
  return out as T;
}

function applyPatch(stages: ResolvedStages, patch: Partial<Record<StageId, { enabled?: unknown; params?: unknown }>>) {
  const out = { ...stages } as Record<StageId, { enabled: boolean; params: object }>;
  for (const id of STAGE_ORDER) {
    const p = patch[id];
    if (!p) continue;
    out[id] = {
      enabled: typeof p.enabled === "boolean" ? p.enabled : out[id].enabled,
      params: mergeParams(out[id].params, p.params),
    };
  }
  return out as ResolvedStages;
}

/** The preset's full stage list. */
export function presetStages(preset: PresetId): ResolvedStages {
  // A fresh copy: callers (the editor) mutate resolved configs.
  return JSON.parse(JSON.stringify(applyPatch(BASE, PRESETS[preset].patch))) as ResolvedStages;
}

/** Stored config → every stage with every param. Unknown presets fall back to `phone-good`. */
export function resolveConfig(cfg: ProcessingConfig | null | undefined): ResolvedConfig {
  const preset: PresetId = isPresetId(cfg?.preset) ? cfg.preset : "phone-good";
  const patch: Partial<Record<StageId, ProcessingStageConfig>> = {};
  for (const s of cfg?.stages ?? []) if ((STAGE_ORDER as readonly string[]).includes(s.id)) patch[s.id as StageId] = s;
  return { preset, stages: applyPatch(presetStages(preset), patch) };
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Resolved config → the minimal stored form (only what differs from the preset). */
export function toStored(cfg: ResolvedConfig): ProcessingConfig {
  const base = presetStages(cfg.preset);
  const stages: ProcessingStageConfig[] = [];
  for (const id of STAGE_ORDER) {
    const want = cfg.stages[id];
    const have = base[id];
    const params: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(want.params)) {
      if (!sameValue(v, (have.params as Record<string, unknown>)[k])) params[k] = v;
    }
    if (want.enabled !== have.enabled || Object.keys(params).length > 0) {
      stages.push({ id, enabled: want.enabled, params });
    }
  }
  return { preset: cfg.preset, stages };
}

/**
 * Untrusted input that should be a ProcessingConfig (a request body, an imported track's settings) →
 * the minimal stored form, or null when it names no known preset. Stage entries without a string `id`
 * are dropped; a missing `enabled` means on, missing `params` none.
 */
export function normaliseConfig(raw: unknown): ProcessingConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as { preset?: unknown; stages?: unknown };
  if (!isPresetId(o.preset)) return null;
  const stages: ProcessingStageConfig[] = [];
  for (const s of Array.isArray(o.stages) ? (o.stages as unknown[]) : []) {
    if (!s || typeof s !== "object") continue;
    const e = s as { id?: unknown; enabled?: unknown; params?: unknown };
    if (typeof e.id !== "string") continue;
    stages.push({
      id: e.id,
      enabled: typeof e.enabled === "boolean" ? e.enabled : true,
      params: e.params && typeof e.params === "object" ? (e.params as Record<string, unknown>) : {},
    });
  }
  return toStored(resolveConfig({ preset: o.preset, stages }));
}

// ---- editor metadata ----

export interface ParamInfo {
  key: string;
  label: string;
  kind: "number" | "boolean" | "text";
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface StageInfo {
  id: StageId;
  label: string;
  description: string;
  required: boolean;
  params: ParamInfo[];
}

const num = (key: string, label: string, unit: string, min: number, max: number, step: number): ParamInfo => ({
  key,
  label,
  kind: "number",
  unit,
  min,
  max,
  step,
});

/** Labels and input ranges for the processing editor. Object-valued params aren't editable here. */
export const STAGE_INFO: readonly StageInfo[] = [
  {
    id: "sanity",
    label: "Sanity",
    description: "Drops impossible coordinates, (0, 0) and timestamps far ahead of when the point arrived.",
    required: false,
    params: [num("maxFutureS", "Max time ahead of arrival", "s", 0, 604_800, 3600)],
  },
  {
    id: "accuracy",
    label: "Accuracy gate",
    description: "Drops fixes whose reported accuracy is worse than the limit (cell fixes have their own limit).",
    required: false,
    params: [
      num("maxAccuracyM", "Max accuracy", "m", 5, 5000, 5),
      num("assumedAccuracyM", "Assumed when missing", "m", 1, 500, 1),
    ],
  },
  {
    id: "spike",
    label: "Spike filter",
    description: "Removes out-and-back glitches: one or two fixes far off the path that return straight away.",
    required: false,
    params: [
      num("minLegM", "Min leg", "m", 10, 10_000, 10),
      num("detourRatio", "Detour ratio", "×", 1.5, 20, 0.5),
      num("maxGapS", "Max gap between fixes", "s", 10, 7200, 10),
      num("minSpeedMps", "Min implied speed", "m/s", 0, 100, 0.5),
    ],
  },
  {
    id: "speed",
    label: "Speed filter",
    description:
      "Drops fixes that would need an impossible speed (GPS jumps), unless they're steady fast travel (a flight), follow a long gap or are confirmed.",
    required: false,
    params: [
      num("maxSpeedMps", "Max speed", "m/s", 5, 400, 1),
      num("flightGapS", "Gap that allows a flight", "s", 60, 86_400, 60),
      num("maxFlightSpeedMps", "Max speed after a gap", "m/s", 50, 1000, 10),
    ],
  },
  {
    id: "stay",
    label: "Stays",
    description: "Finds places you stayed and collapses the stationary scribble to one point.",
    required: false,
    params: [
      num("radiusM", "Radius", "m", 10, 1000, 5),
      num("minDurationS", "Min duration", "s", 60, 7200, 30),
      num("mergeGapS", "Merge stays closer than", "s", 0, 7200, 60),
      num("mergeDistM", "Merge stays within", "m", 0, 1000, 10),
    ],
  },
  {
    id: "segment",
    label: "Moves",
    description: "Splits travel between stays into moves, breaking at long gaps that also cover distance.",
    required: true,
    params: [
      num("gapSplitS", "Split at gaps over", "s", 60, 86_400, 60),
      num("gapSplitMinDistM", "…that cover at least", "m", 0, 100_000, 100),
    ],
  },
  {
    id: "mode",
    label: "Travel mode",
    description: "Labels each move (walk, run, cycle, vehicle, flight…) from speeds or the source's activity.",
    required: false,
    params: [
      num("walkMaxMps", "Walk up to", "m/s", 0.5, 5, 0.1),
      num("runMaxMps", "Run up to", "m/s", 1, 8, 0.1),
      num("cycleMaxMps", "Cycle up to", "m/s", 2, 20, 0.5),
      num("flightMinMps", "Flight from", "m/s", 30, 300, 5),
      { key: "useSourceActivity", label: "Use the source's activity", kind: "boolean" },
      num("minSourceConfidence", "Min activity confidence", "%", 0, 100, 5),
      { key: "forceMode", label: "Force mode (blank = detect)", kind: "text" },
    ],
  },
  {
    id: "smooth",
    label: "Smoothing",
    description: "Kalman smoothing of moving points (raw points are kept). No point moves further than the max shift.",
    required: false,
    params: [
      num("processNoise", "Process noise", "m/s²", 0.1, 20, 0.1),
      num("resetGapS", "Restart after gaps over", "s", 10, 3600, 10),
      num("maxShiftM", "Max shift", "m", 0, 100, 1),
    ],
  },
];
