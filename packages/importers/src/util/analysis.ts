import type { AnalysisSource, ImportAnalysis, TrackSourceType } from "@outside/shared";
import { dayRuns, suggestGroups, type GroupInput } from "./grouping";

const SAMPLE_MAX = 2000;

/** Keeps an evenly spread sample of at most 2,000 coordinates, without knowing the total up front. */
export class Sampler {
  coords: [number, number][] = [];
  private stride = 1;
  private seen = 0;

  add(lon: number, lat: number): void {
    if (this.seen++ % this.stride !== 0) return;
    this.coords.push([Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5]);
    if (this.coords.length >= SAMPLE_MAX) {
      this.coords = this.coords.filter((_, i) => i % 2 === 0);
      this.stride *= 2;
    }
  }
}

interface SourceAcc {
  source: AnalysisSource;
  sampler: Sampler;
  days: Set<number>;
}

export interface BuilderOptions {
  /** Suggest groups of sources that hand off (successive devices of one person). */
  groups?: boolean;
  /** Name for a suggested group; defaults to the label of its member with the most points. */
  groupLabel?: (members: GroupInput[]) => string;
}

const DAY_MS = 86_400_000;

/** Accumulates per-source counts, time ranges and samples during analyse(). */
export class AnalysisBuilder {
  private readonly sources = new Map<string, SourceAcc>();
  readonly counts: ImportAnalysis["counts"] = {};
  readonly warnings: string[] = [];
  needsDefaultTrack = false;

  constructor(
    private readonly sourceType: TrackSourceType,
    private readonly options: BuilderOptions = {},
  ) {}

  source(key: string, label: string, sourceType: TrackSourceType = this.sourceType): AnalysisSource {
    let acc = this.sources.get(key);
    if (!acc) {
      acc = {
        source: { key, label, suggestedSourceType: sourceType, points: 0, from: null, to: null },
        sampler: new Sampler(),
        days: new Set(),
      };
      this.sources.set(key, acc);
    }
    return acc.source;
  }

  /** Count a point (or any timed record) for a source and extend its range. */
  point(key: string, label: string, ts: number, lon?: number, lat?: number): void {
    const s = this.source(key, label);
    s.points++;
    this.counts.points = (this.counts.points ?? 0) + 1;
    this.range(s, ts);
    const acc = this.sources.get(key)!;
    acc.days.add(Math.floor(ts / DAY_MS));
    if (lon !== undefined && lat !== undefined) acc.sampler.add(lon, lat);
  }

  range(s: AnalysisSource, ts: number, end = ts): void {
    if (s.from === null || ts < s.from) s.from = ts;
    if (s.to === null || end > s.to) s.to = end;
  }

  sample(key: string, lon: number, lat: number): void {
    this.sources.get(key)?.sampler.add(lon, lat);
  }

  count(kind: keyof ImportAnalysis["counts"], n = 1): void {
    this.counts[kind] = (this.counts[kind] ?? 0) + n;
  }

  warn(msg: string): void {
    if (!this.warnings.includes(msg) && this.warnings.length < 50) this.warnings.push(msg);
  }

  build(): ImportAnalysis {
    const accs = [...this.sources.values()].sort(
      (a, b) => b.source.points - a.source.points || (b.source.segments ?? 0) - (a.source.segments ?? 0),
    );
    let groups: ImportAnalysis["groups"];
    if (this.options.groups) {
      const inputs = accs.map((a) => ({
        key: a.source.key,
        label: a.source.label,
        points: a.source.points,
        days: a.days,
      }));
      const suggested = suggestGroups(inputs);
      groups = suggested.map((g) => ({
        id: g.id,
        label: this.options.groupLabel?.(g.members) ?? [...g.members].sort((x, y) => y.points - x.points)[0]!.label,
      }));
      for (const g of suggested) for (const m of g.members) this.sources.get(m.key)!.source.group = g.id;
    }
    for (const a of accs) if (a.days.size > 0) a.source.dayRuns = dayRuns(a.days);
    return {
      groups,
      sources: accs.map((a) => a.source),
      counts: this.counts,
      sample: accs
        .filter((a) => a.sampler.coords.length > 0)
        .map((a) => ({ key: a.source.key, coords: a.sampler.coords })),
      warnings: this.warnings,
      needsDefaultTrack: this.needsDefaultTrack || undefined,
    };
  }
}
