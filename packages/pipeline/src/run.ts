// Runs every stage in order (docs/09-processing.md#stages).
import type { ResolvedConfig } from "./config";
import { accuracy, applyOverrides, sanity, speed, spike } from "./stages/filters";
import { buildSegments, classifyModes, detectStays, smooth } from "./stages/segments";
import type { WorkPoint } from "./stages/work";
import type { FlagId, Override, PipelineResult, PointFlag, ProcessedPoint, RawPoint } from "./types";

export interface RunOptions {
  /**
   * Start of the range to output. Earlier points are context for the filters only (spike and
   * speed need the previous kept point); segmentation starts here, so a chunked run never splits
   * or duplicates a segment at its start.
   */
  coreFrom?: number;
  /**
   * End of the range this run is responsible for. Output stops at the start of the last segment
   * that began at or before `coreTo` (see `nextFrom`), so the next chunk re-detects it whole.
   */
  coreTo?: number;
}

export function runPipeline(
  raw: readonly RawPoint[],
  cfg: ResolvedConfig,
  overrides: readonly Override[] = [],
  opts: RunOptions = {},
): PipelineResult {
  const { stages } = cfg;
  const assumed = stages.accuracy.params.assumedAccuracyM;
  const sorted = isSorted(raw) ? raw : [...raw].sort((a, b) => a.ts - b.ts);
  let pts: WorkPoint[] = sorted.map((p) => ({
    ...p,
    eacc: typeof p.acc === "number" && Number.isFinite(p.acc) && p.acc > 0 ? p.acc : assumed,
    protect: false,
    outLat: p.lat,
    outLon: p.lon,
    state: "moving",
    seg: -1,
  }));
  const flags: PointFlag[] = [];

  pts = applyOverrides(pts, overrides, flags);
  if (stages.sanity.enabled) pts = sanity(pts, stages.sanity.params, flags);
  else pts = pts.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (stages.accuracy.enabled) pts = accuracy(pts, stages.accuracy.params, flags);
  if (stages.spike.enabled) pts = spike(pts, stages.spike.params, flags);
  if (stages.speed.enabled) pts = speed(pts, stages.speed.params, flags);

  const coreFrom = opts.coreFrom ?? -Infinity;
  if (opts.coreFrom !== undefined) pts = pts.filter((p) => p.ts >= coreFrom);

  const stays = stages.stay.enabled ? detectStays(pts, stages.stay.params) : [];
  let segments = buildSegments(pts, stays, stages.segment.params);
  if (stages.mode.enabled) classifyModes(pts, segments, stages.mode.params);
  if (stages.smooth.enabled) smooth(pts, stages.smooth.params, flags);

  // Chunk end: stop at the start of the last segment that began inside the core.
  let cut = Infinity;
  let nextFrom: number | null = null;
  if (opts.coreTo !== undefined && pts.length > 0 && pts[pts.length - 1]!.ts > opts.coreTo) {
    const coreTo = opts.coreTo;
    let lastStart: number | null = null;
    for (const s of segments) if (s.startTs <= coreTo) lastStart = s.startTs;
    const first = pts[0]!.ts;
    // One segment longer than the whole chunk: cut it at the core end rather than never advancing.
    cut = lastStart !== null && lastStart > first ? lastStart : coreTo + 1;
    nextFrom = cut;
    segments = segments.filter((s) => s.startTs < cut);
    const tail = segments[segments.length - 1];
    if (tail && tail.endTs >= cut) {
      const inside = pts.filter((p) => p.seg === segments.length - 1 && p.ts < cut);
      tail.endTs = inside.length ? inside[inside.length - 1]!.ts : tail.startTs;
      tail.pointCount = inside.length;
    }
  } else if (opts.coreTo !== undefined) {
    // Nothing kept beyond the core: flags for dropped points in the padding belong to the next chunk.
    cut = opts.coreTo + 1;
  }

  const processed: ProcessedPoint[] = [];
  for (const p of pts) {
    if (p.ts >= cut) break;
    processed.push({
      ts: p.ts,
      lat: p.outLat,
      lon: p.outLon,
      acc: p.eacc,
      spd: p.spd ?? null,
      brg: p.brg ?? null,
      state: p.state,
      seg: p.seg,
    });
  }
  const outFlags = flags.filter((f) => f.ts >= coreFrom && f.ts < cut).sort((a, b) => a.ts - b.ts);
  const counts: Partial<Record<FlagId, number>> = {};
  for (const f of outFlags) counts[f.flag] = (counts[f.flag] ?? 0) + 1;
  const input = sorted.filter((p) => p.ts >= coreFrom && p.ts < cut).length;
  return { processed, flags: outFlags, segments, nextFrom, stats: { input, kept: processed.length, flags: counts } };
}

function isSorted(points: readonly RawPoint[]): boolean {
  for (let i = 1; i < points.length; i++) if (points[i]!.ts < points[i - 1]!.ts) return false;
  return true;
}
