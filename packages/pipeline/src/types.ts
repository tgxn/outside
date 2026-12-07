// Pipeline data shapes (docs/09-processing.md). Times are epoch ms UTC, distances metres,
// speeds m/s, as everywhere else (CLAUDE.md rules 5 and 6).

/** One raw fix as stored in `points`. Optional fields are absent or null when unknown. */
export interface RawPoint {
  ts: number;
  lat: number;
  lon: number;
  acc?: number | null;
  alt?: number | null;
  spd?: number | null;
  brg?: number | null;
  src?: string | null;
  act?: string | null;
  actConf?: number | null;
  receivedAt?: number | null;
}

/** Stages in their fixed run order. `overrides` always runs; the rest are configurable. */
export const STAGE_ORDER = ["sanity", "accuracy", "spike", "speed", "stay", "segment", "mode", "smooth"] as const;
export type StageId = (typeof STAGE_ORDER)[number];

export type FlagId =
  | "override_excluded"
  | "invalid_coord"
  | "bad_ts"
  | "low_accuracy"
  | "spike"
  | "impossible_speed"
  | "gap_jump"
  | "smoothed";

/** Flags that remove the point from the processed output. */
export const DROP_FLAGS: ReadonlySet<FlagId> = new Set([
  "override_excluded",
  "invalid_coord",
  "bad_ts",
  "low_accuracy",
  "spike",
  "impossible_speed",
]);

export interface PointFlag {
  ts: number;
  stage: StageId | "overrides";
  flag: FlagId;
  /** The numbers behind the decision, shown by the editor's inspector. */
  detail?: Record<string, number | string | boolean>;
}

/** A manual time range from `track_overrides`. */
export interface Override {
  fromTs: number;
  toTs: number;
  action: "exclude" | "include";
}

export type PointState = "moving" | "stationary";

export interface ProcessedPoint {
  ts: number;
  /** Smoothed position for moving points; the stay centroid for stationary ones. */
  lat: number;
  lon: number;
  /** Effective accuracy (raw, or the assumed accuracy when the fix had none). */
  acc: number;
  spd: number | null;
  brg: number | null;
  state: PointState;
  /** Index into `PipelineResult.segments`. */
  seg: number;
}

export type SegmentKind = "stay" | "move";

export interface Segment {
  kind: SegmentKind;
  startTs: number;
  endTs: number;
  /** Stay centroid (null for moves). */
  lat: number | null;
  lon: number | null;
  /** Stay radius: the furthest member point from the centroid (null for moves). */
  radiusM: number | null;
  mode: string | null;
  modeConfidence: number | null;
  distanceM: number;
  pointCount: number;
  stats: Record<string, number | string>;
}

export interface PipelineStats {
  input: number;
  kept: number;
  flags: Partial<Record<FlagId, number>>;
}

export interface PipelineResult {
  processed: ProcessedPoint[];
  flags: PointFlag[];
  segments: Segment[];
  /**
   * With `coreTo`: where the next chunk should start (the start of the last segment that began
   * inside the core, so no segment is cut in two). null when nothing kept lies beyond the core:
   * the next chunk then starts at the first raw point after `coreTo`.
   */
  nextFrom: number | null;
  stats: PipelineStats;
}
