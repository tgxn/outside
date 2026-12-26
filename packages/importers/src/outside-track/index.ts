// Outside track exports (GET /tracks/:id/export): one track per file, moved between Outside servers
// (docs/adr/0020-track-export-format.md). Each file is read in one streaming pass; the server
// writes the header and settings first and the points last.
import {
  HEALTH_METRICS,
  NETWORK_TYPES,
  POINT_SOURCES,
  TRACK_EXPORT_FORMAT,
  TRACK_SOURCE_TYPES,
  trackExportOrigin,
  type DeviceReading,
  type HealthMetric,
  type HealthRecordData,
  type IngestPoint,
  type TrackSourceType,
} from "@outside/shared";
import type {
  Importer,
  ImportFile,
  NormalisedActivity,
  NormalisedPlace,
  NormalisedSegment,
  TrackSettings,
} from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { ByteCounter, throwIfAborted, totalSize } from "../util/files";
import { point, validLatLon } from "../util/geo";
import { jsonMembers, type JsonMember } from "../util/json";
import { activityKey, healthSeries, type SensorSample } from "../util/workout";

/** The newest format version this importer reads. */
const VERSION = 1;
const POINT_BATCH = 5000;
const SEGMENT_BATCH = 500;
const HEALTH_BATCH = 200;
const DAY_MS = 86_400_000;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const oneOf = <T extends string>(v: unknown, values: readonly T[]): T | undefined =>
  values.includes(v as T) ? (v as T) : undefined;

interface Header {
  /** The track's id on the server that exported it. */
  id: string;
  key: string;
  label: string;
  sourceType: TrackSourceType;
  settings: TrackSettings;
}

export function readHeader(v: unknown, file: string): Header {
  const t = obj(v);
  const id = str(t?.id);
  if (!t || !id || !/^[\w-]{1,64}$/.test(id)) throw new Error(`${file}: the track header has no valid id`);
  return {
    id,
    key: trackExportOrigin(id),
    label: str(t.name)?.trim().slice(0, 100) || "Imported track",
    sourceType: oneOf(t.sourceType, TRACK_SOURCE_TYPES) ?? "import",
    settings: {
      color: str(t.color),
      icon: str(t.icon)?.slice(0, 64) ?? null,
      processing: t.processing,
      origins: Array.isArray(t.origins) ? t.origins.filter((o): o is string => typeof o === "string" && o !== "") : [],
    },
  };
}

/** A raw point as written by the export (the ingest shape); out-of-range optional fields are dropped. */
export function toPoint(v: unknown): IngestPoint | null {
  const o = obj(v);
  const ts = num(o?.ts);
  const lat = num(o?.lat);
  const lon = num(o?.lon);
  if (!o || ts === null || lat === null || lon === null || !validLatLon(lat, lon)) return null;
  const metrics = obj(o.metrics);
  return point({
    ts,
    lat,
    lon,
    acc: o.acc,
    alt: o.alt,
    vacc: o.vacc,
    spd: o.spd,
    brg: o.brg,
    src: oneOf(o.src, POINT_SOURCES),
    batt: o.batt,
    chg: typeof o.chg === "boolean" ? o.chg : undefined,
    net: oneOf(o.net, NETWORK_TYPES),
    act: str(o.act) ?? undefined,
    actConf: o.actConf,
    metrics: metrics
      ? Object.fromEntries(Object.entries(metrics).filter((e): e is [string, number] => num(e[1]) !== null))
      : undefined,
    extra: obj(o.extra) ?? undefined,
  });
}

/** The heart rate, cadence and power older exports kept on their points (`metrics`), taken off the point. */
export function takeSensors(p: IngestPoint): SensorSample | null {
  if (!p.metrics) return null;
  const { hr, cad, power, ...rest } = p.metrics;
  if (Object.keys(rest).length > 0) p.metrics = rest;
  else delete p.metrics;
  const s: SensorSample = { ts: p.ts };
  for (const [k, v] of Object.entries({ hr, cad, power })) if (v !== undefined) s[k as HealthMetric] = v;
  return Object.keys(s).length > 1 ? s : null;
}

/**
 * Turns those values into health records, one per workout (or UTC day outside any), under the ids the
 * same workout's file or a server upgrade gives them. Points come in time order, so a workout's record is
 * complete, and let go of, once the points have passed its end.
 */
export class SensorCollector {
  private readonly activities: { key: string; startTs: number; endTs: number }[] = [];
  private readonly open = new Map<string, { endTs: number; samples: SensorSample[] }>();

  constructor(private readonly trackId: string) {}

  activity(a: NormalisedActivity): void {
    this.activities.push({ key: activityKey(a), startTs: a.startTs, endTs: a.endTs });
    this.activities.sort((x, y) => x.startTs - y.startTs);
  }

  /** Add a sample; returns the records it completed. */
  add(s: SensorSample): HealthRecordData[] {
    const done = this.finish(s.ts);
    const a = this.activities.find((x) => x.startTs <= s.ts && x.endTs >= s.ts);
    const day = Math.floor(s.ts / DAY_MS) * DAY_MS;
    const key = a?.key ?? `track:${this.trackId}:${new Date(day).toISOString().slice(0, 10)}`;
    let o = this.open.get(key);
    if (!o) this.open.set(key, (o = { endTs: a?.endTs ?? day + DAY_MS, samples: [] }));
    o.samples.push(s);
    return done;
  }

  finish(before = Infinity): HealthRecordData[] {
    const out: HealthRecordData[] = [];
    for (const [key, o] of this.open) {
      if (o.endTs >= before) continue;
      out.push(...healthSeries(o.samples, key));
      this.open.delete(key);
    }
    return out;
  }
}

export function toReading(v: unknown): DeviceReading | null {
  const o = obj(v);
  const ts = num(o?.ts);
  const data = obj(o?.data);
  if (ts === null || !data) return null;
  const kept = Object.entries(data).filter(
    (e): e is [string, number | string | boolean] => num(e[1]) !== null || ["string", "boolean"].includes(typeof e[1]),
  );
  return kept.length > 0 ? { ts, data: Object.fromEntries(kept) } : null;
}

/** A health record; the server checks that its value or series makes sense. */
export function toHealth(v: unknown): HealthRecordData | null {
  const o = obj(v);
  const metric = oneOf(o?.metric, HEALTH_METRICS);
  const externalId = str(o?.externalId);
  const startTs = num(o?.startTs);
  const endTs = num(o?.endTs);
  if (!o || !metric || !externalId || startTs === null || endTs === null) return null;
  const numbers = (x: unknown) => (Array.isArray(x) && x.every((n) => num(n) !== null) ? (x as number[]) : null);
  return {
    metric,
    externalId,
    origin: str(o.origin),
    startTs,
    endTs,
    value: num(o.value),
    offsetsMs: numbers(o.offsetsMs),
    values: numbers(o.values),
  };
}

function toOverride(v: unknown): NonNullable<TrackSettings["overrides"]>[number] | null {
  const o = obj(v);
  const fromTs = num(o?.fromTs);
  const toTs = num(o?.toTs);
  const action = oneOf(o?.action, ["exclude", "include"] as const);
  if (!o || fromTs === null || toTs === null || toTs < fromTs || !action) return null;
  return { fromTs: Math.round(fromTs), toTs: Math.round(toTs), action, note: str(o.note)?.slice(0, 500) ?? null };
}

export function toActivity(v: unknown): NormalisedActivity | null {
  const o = obj(v);
  const startTs = num(o?.startTs);
  const endTs = num(o?.endTs);
  if (!o || startTs === null || endTs === null) return null;
  return {
    externalId: str(o.externalId),
    name: str(o.name),
    sport: str(o.sport) ?? "other",
    startTs,
    endTs,
    distanceM: num(o.distanceM),
    durationS: num(o.durationS),
    movingS: num(o.movingS),
    elevationGainM: num(o.elevationGainM),
    stats: obj(o.stats) ?? undefined,
    sourceFile: str(o.sourceFile),
  };
}

function toPlace(v: unknown): NormalisedPlace | null {
  const o = obj(v);
  const lat = num(o?.lat);
  const lon = num(o?.lon);
  const name = str(o?.name);
  const source = str(o?.source);
  if (!o || lat === null || lon === null || !validLatLon(lat, lon) || !name || !source) return null;
  const ids = obj(o.externalIds);
  return {
    name,
    notes: str(o.notes),
    lat,
    lon,
    radiusM: num(o.radiusM),
    source,
    externalIds: ids
      ? Object.fromEntries(Object.entries(ids).filter((e): e is [string, string] => typeof e[1] === "string"))
      : undefined,
    details: obj(o.details) ?? undefined,
    ts: num(o.sourceTs),
    // The place's own style, whole (it can hold more than a colour and icon).
    style: (obj(o.style) as NormalisedPlace["style"]) ?? null,
  };
}

export function toSegment(v: unknown): NormalisedSegment | null {
  const o = obj(v);
  const kind = oneOf(o?.kind, ["stay", "move"] as const);
  const startTs = num(o?.startTs);
  const endTs = num(o?.endTs);
  if (!o || !kind || startTs === null || endTs === null) return null;
  const geom = obj(o.geom);
  return {
    kind,
    startTs,
    endTs,
    geom: geom && typeof geom.type === "string" ? (geom as unknown as NormalisedSegment["geom"]) : null,
    mode: str(o.mode),
    modeConfidence: num(o.modeConfidence),
    distanceM: num(o.distanceM),
    place: o.place ? toPlace(o.place) : null,
    stats: obj(o.stats) ?? undefined,
  };
}

/** A file's members after the format and version check; anything else is not ours. */
async function* members(f: ImportFile, onBytes?: (n: number) => void): AsyncGenerator<JsonMember> {
  let ours = false;
  for await (const m of jsonMembers(f, onBytes)) {
    if (!ours) {
      if (m.key !== "format" || m.value !== TRACK_EXPORT_FORMAT) {
        throw new Error(`${f.relPath} is not an Outside track export`);
      }
      ours = true;
      continue;
    }
    if (m.key === "version") {
      if (typeof m.value !== "number" || m.value > VERSION) {
        throw new Error(
          `${f.relPath} is format version ${String(m.value)}, newer than this server reads (${VERSION}): update this server first`,
        );
      }
      continue;
    }
    yield m;
  }
  if (!ours) throw new Error(`${f.relPath} is empty`);
}

const DATA_MEMBERS: ReadonlySet<string> = new Set(["activities", "segments", "health", "readings", "points"]);

const needHeader = (h: Header | null, f: ImportFile): Header => {
  if (!h) throw new Error(`${f.relPath}: the track header must come before the track's data`);
  return h;
};

export const outsideTrack: Importer = {
  id: "outside-track",
  label: "Outside track export",
  produces: ["points", "segments", "activities", "places", "readings", "health"],
  sourceType: "import",
  howTo: {
    source: "Another Outside server: Tracks → Export on the track's row",
    files: "One .json file per track (several at once is fine; .json.gz too)",
    notes: [
      "Each file becomes one track with its raw points, phone readings, imported visits and trips, workouts and the places they visited. The server re-processes it after the import.",
      "Heart rate, cadence and power from its workouts go to your health data, not the track.",
      "A new track keeps the file's name, colour, processing settings and manual corrections. Importing into a track you already have adds only the data.",
      "Importing the same file, or a newer export of the same track, again finds the track it made and adds only what's new. On the server that exported it, the file finds the original track.",
    ],
    verified: true,
  },
  detect(f) {
    if (f.ext !== "json") return 0;
    return /^\uFEFF?\s*\{\s*"format"\s*:\s*"outside-track"/.test(f.text) ? 0.99 : 0;
  },

  async analyse(files, ctx) {
    const a = new AnalysisBuilder("import");
    const bytes = new ByteCounter(totalSize(files));
    let rows = 0;
    let settings = 0;
    for (const f of files) {
      let h: Header | null = null;
      for await (const m of members(f, bytes.add)) {
        if ((++rows & 0x3fff) === 0) {
          throwIfAborted(ctx.signal);
          ctx.progress({ phase: "analysing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
        }
        if (m.key === "track") {
          h = readHeader(m.value, f.relPath);
          a.source(h.key, h.label, h.sourceType);
          continue;
        }
        if (!m.item) continue;
        const { key, label } = needHeader(h, f);
        const src = a.source(key, label);
        if (m.key === "points") {
          const p = toPoint(m.value);
          if (p) a.point(key, label, p.ts, p.lon, p.lat);
          else a.count("skipped");
        } else if (m.key === "segments") {
          const s = toSegment(m.value);
          if (!s) a.count("skipped");
          else {
            a.count("segments");
            src.segments = (src.segments ?? 0) + 1;
            a.range(src, s.startTs, s.endTs);
          }
        } else if (m.key === "activities") {
          const x = toActivity(m.value);
          if (!x) a.count("skipped");
          else {
            a.count("activities");
            src.activities = (src.activities ?? 0) + 1;
            a.range(src, x.startTs, x.endTs);
          }
        } else if (m.key === "health") a.count(toHealth(m.value) ? "health" : "skipped");
        else if (m.key === "overrides") settings++;
      }
      needHeader(h, f);
    }
    if (settings > 0) {
      a.warn(
        `${settings === 1 ? "1 manual correction" : `${settings} manual corrections`} (processing overrides) come along only into a new track; an existing track keeps its own.`,
      );
    }
    return a.build();
  },

  async run(files, sink, ctx) {
    const bytes = new ByteCounter(totalSize(files));
    let rows = 0;
    for (const f of files) {
      let h: Header | null = null;
      const overrides: NonNullable<TrackSettings["overrides"]> = [];
      let settled = false;
      let points: IngestPoint[] = [];
      let segments: NormalisedSegment[] = [];
      let readings: DeviceReading[] = [];
      let health: HealthRecordData[] = [];
      let sensors: SensorCollector | null = null;
      // The track's settings go first, so a run that stops part-way still made a track that has them.
      const settle = async (): Promise<string> => {
        const header = needHeader(h, f);
        if (!settled) {
          settled = true;
          await sink.trackSettings(header.key, { ...header.settings, overrides });
        }
        return header.key;
      };
      const flush = async (): Promise<void> => {
        if (!h) return;
        if (segments.length > 0) await sink.segments(h.key, segments);
        if (points.length > 0) await sink.points(h.key, points);
        if (readings.length > 0) await sink.readings(h.key, readings);
        if (health.length > 0) await sink.health(h.key, health);
        segments = [];
        points = [];
        readings = [];
        health = [];
      };
      for await (const m of members(f, bytes.add)) {
        if ((++rows & 0x3fff) === 0) {
          throwIfAborted(ctx.signal);
          ctx.progress({ phase: "importing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
        }
        if (m.key === "track") {
          if (h) throw new Error(`${f.relPath} has more than one track header`);
          h = readHeader(m.value, f.relPath);
          continue;
        }
        if (!m.item) continue;
        if (m.key === "overrides") {
          needHeader(h, f);
          const o = toOverride(m.value);
          if (o) overrides.push(o);
          else sink.rejected("bad_override", f.relPath);
          continue;
        }
        if (!DATA_MEMBERS.has(m.key)) continue;
        const key = await settle();
        sensors ??= new SensorCollector(needHeader(h, f).id);
        if (m.key === "activities") {
          const x = toActivity(m.value);
          if (x) {
            await sink.activity(key, x);
            sensors.activity(x);
          } else sink.rejected("bad_activity", f.relPath);
        } else if (m.key === "readings") {
          const r = toReading(m.value);
          if (!r) sink.rejected("bad_reading", f.relPath);
          else if (readings.push(r) >= POINT_BATCH) await flush();
        } else if (m.key === "health") {
          const r = toHealth(m.value);
          if (!r) sink.rejected("bad_health_record", f.relPath);
          else if (health.push(r) >= HEALTH_BATCH) await flush();
        } else if (m.key === "segments") {
          const s = toSegment(m.value);
          if (!s) sink.rejected("bad_segment", f.relPath);
          else if (segments.push(s) >= SEGMENT_BATCH) await flush();
        } else {
          const p = toPoint(m.value);
          if (!p) {
            sink.rejected("no_position", f.relPath);
            continue;
          }
          const s = takeSensors(p);
          if (s) health.push(...sensors.add(s));
          if (points.push(p) >= POINT_BATCH || health.length >= HEALTH_BATCH) await flush();
        }
      }
      needHeader(h, f);
      await settle();
      if (sensors) health.push(...sensors.finish());
      await flush();
    }
  },
};
