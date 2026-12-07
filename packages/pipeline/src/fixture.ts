// Regression fixtures (docs/09-processing.md#fixtures). Exported from the editor anonymised:
// positions are moved to a neutral origin in a local metric frame (so distances, speeds and
// shapes are unchanged) and times are shifted to start on 2020-01-01 UTC.
import type { ProcessingConfig } from "@outside/shared/types";
import type { ResolvedConfig } from "./config";
import { enu } from "./geo";
import type { FlagId, Override, PipelineResult, RawPoint } from "./types";

export const FIXTURE_ORIGIN = { lat: 45, lon: 10 } as const;
export const FIXTURE_EPOCH = Date.UTC(2020, 0, 1);

export interface FixtureExpected {
  flags: Partial<Record<FlagId, number>>;
  segments: { kind: string; mode: string | null; startTs: number; endTs: number }[];
}

export interface Fixture {
  name: string;
  note?: string;
  config: ProcessingConfig;
  overrides: Override[];
  rawPoints: RawPoint[];
  expected: FixtureExpected;
}

/** Points and overrides moved to the neutral origin and epoch. Only pipeline inputs are kept. */
export function anonymise(points: readonly RawPoint[], overrides: readonly Override[] = []) {
  const first = points[0];
  if (!first) return { points: [] as RawPoint[], overrides: [] as Override[] };
  const from = enu(first.lat, first.lon);
  const to = enu(FIXTURE_ORIGIN.lat, FIXTURE_ORIGIN.lon);
  const shift = FIXTURE_EPOCH - first.ts;
  const round = (v: number) => Math.round(v * 1e7) / 1e7;
  return {
    points: points.map((p): RawPoint => {
      const [x, y] = from.toXY(p.lat, p.lon);
      const [lat, lon] = to.toLatLon(x, y);
      return {
        ts: p.ts + shift,
        lat: round(lat),
        lon: round(lon),
        acc: p.acc ?? null,
        alt: p.alt ?? null,
        spd: p.spd ?? null,
        brg: p.brg ?? null,
        src: p.src ?? null,
        act: p.act ?? null,
        actConf: p.actConf ?? null,
        // Only "how far ahead of arrival" matters (the sanity stage); when it arrived doesn't.
        receivedAt: typeof p.receivedAt === "number" ? Math.min(p.receivedAt, p.ts) + shift : null,
      };
    }),
    overrides: overrides.map((o) => ({ ...o, fromTs: o.fromTs + shift, toTs: o.toTs + shift })),
  };
}

export function expectedFrom(result: PipelineResult): FixtureExpected {
  const flags = { ...result.stats.flags };
  delete flags.smoothed; // info only; it moves with every smoothing tweak
  return {
    flags,
    segments: result.segments.map((s) => ({ kind: s.kind, mode: s.mode, startTs: s.startTs, endTs: s.endTs })),
  };
}

/** Build an anonymised fixture from a day the editor shows. */
export function makeFixture(
  name: string,
  points: readonly RawPoint[],
  overrides: readonly Override[],
  config: ProcessingConfig,
  run: (points: RawPoint[], cfg: ResolvedConfig, overrides: Override[]) => PipelineResult,
  resolved: ResolvedConfig,
  note?: string,
): Fixture {
  const anon = anonymise(points, overrides);
  return {
    name,
    ...(note ? { note } : {}),
    config,
    overrides: anon.overrides,
    rawPoints: anon.points,
    expected: expectedFrom(run(anon.points, resolved, anon.overrides)),
  };
}
