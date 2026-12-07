// Google Takeout Location History: Records.json (+ Settings.json for device names).
// docs/08-importers.md#google-takeout-recordsjson
import type { IngestPoint, PointSource } from "@outside/shared";
import type { Importer, ImportFile } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { ByteCounter, readJson, throwIfAborted, totalSize } from "../util/files";
import { compact, fromE7, point, parseTime, validLatLon } from "../util/geo";
import { jsonArrayItems } from "../util/json";

interface GoogleLocation {
  latitudeE7?: number;
  longitudeE7?: number;
  timestamp?: string;
  timestampMs?: string;
  accuracy?: number;
  altitude?: number;
  verticalAccuracy?: number;
  velocity?: number;
  heading?: number;
  source?: string;
  deviceTag?: number;
  platformType?: string;
  formFactor?: string;
  deviceDesignation?: string;
  batteryCharging?: boolean;
  placeId?: string;
  activity?: { timestamp?: string; activity?: { type?: string; confidence?: number }[] }[];
}

interface GoogleSettings {
  deviceSettings?: { deviceTag?: number; devicePrettyName?: string; platformType?: string }[];
}

const BATCH = 5000;
/** Flush every source's buffer once this many points are waiting in total (Records.json can hold dozens of devices). */
const MAX_BUFFERED = 10_000;

const SOURCES: Record<string, PointSource> = {
  gps: "gps",
  wifi: "wifi",
  cell: "cell",
  network: "network",
  manual: "manual",
  unknown: "unknown",
};

export const sourceKey = (tag: number | undefined): string =>
  tag === undefined ? "google:records" : `google:deviceTag:${tag}`;

function isSettings(f: { relPath: string }): boolean {
  return /(^|\/)settings\.json$/i.test(f.relPath);
}

async function deviceNames(files: ImportFile[]): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  for (const f of files.filter(isSettings)) {
    const s = await readJson<GoogleSettings>(f).catch(() => null);
    for (const d of s?.deviceSettings ?? []) {
      if (typeof d.deviceTag === "number" && d.devicePrettyName) names.set(d.deviceTag, d.devicePrettyName);
    }
  }
  return names;
}

export const labelFor = (tag: number | undefined, names: Map<number, string>): string =>
  tag === undefined ? "Google (no device)" : (names.get(tag) ?? `Google device ${tag}`);

/** Normalise one Records.json location. null = no usable position. */
export function toPoint(l: GoogleLocation): IngestPoint | null {
  if (typeof l.latitudeE7 !== "number" || typeof l.longitudeE7 !== "number") return null;
  const lat = fromE7(l.latitudeE7, 90);
  const lon = fromE7(l.longitudeE7, 180);
  const ts = parseTime(l.timestamp ?? l.timestampMs);
  if (ts === null || !validLatLon(lat, lon)) return null;

  const rawSource = l.source?.toLowerCase();
  const src = rawSource ? (SOURCES[rawSource] ?? "unknown") : undefined;
  // Highest-confidence activity from the first activity record, which is closest to the fix.
  let act: string | undefined;
  let actConf: number | undefined;
  for (const a of l.activity?.[0]?.activity ?? []) {
    if (a.type && (actConf === undefined || (a.confidence ?? 0) > actConf)) {
      act = a.type.toLowerCase();
      actConf = a.confidence ?? undefined;
    }
  }
  return point({
    ts,
    lat,
    lon,
    acc: l.accuracy,
    alt: l.altitude,
    vacc: l.verticalAccuracy,
    spd: l.velocity,
    brg: l.heading,
    src,
    chg: l.batteryCharging,
    act,
    actConf,
    extra: compact({
      googleSource: rawSource && src !== rawSource ? l.source : undefined,
      formFactor: l.formFactor,
      deviceDesignation: l.deviceDesignation === "UNKNOWN" ? undefined : l.deviceDesignation,
      placeId: l.placeId,
    }),
  });
}

export const googleRecords: Importer = {
  id: "google-records",
  label: "Google Location History (Records.json)",
  produces: ["points"],
  sourceType: "import",
  howTo: {
    source: "Google Takeout → Location History (Timeline)",
    files: "Location History/Records.json, plus Settings.json from the same folder",
    notes: [
      "Include Settings.json to name tracks after your devices (e.g. “Pixel 6 Pro”); devices it doesn't list are named by their Google device number.",
      "Google gives each phone (and each reinstall) its own device number. Devices that hand off to each other are suggested as one track; devices that recorded at the same time stay separate. You can change the grouping before importing.",
      "Records.json can be several GB: an admin can copy it into the server's import inbox instead of uploading it.",
      "Takeout stopped including Location History in 2024; newer history is exported from the phone (Timeline.json).",
    ],
    verified: true,
  },
  detect(f) {
    if (f.ext !== "json") return 0;
    if (/"locations"\s*:\s*\[/.test(f.text) && /latitudeE7/.test(f.text)) return 0.95;
    // Settings.json rides along with Records.json to supply device names.
    if (isSettings(f) && /"deviceSettings"/.test(f.text)) return 0.9;
    return 0;
  },

  async analyse(files, ctx) {
    const names = await deviceNames(files);
    const a = new AnalysisBuilder("import", {
      groups: true,
      groupLabel: (members) => {
        // A device Settings.json named, if it recorded a real share of the group; else "Google phone 2014–2019".
        const total = members.reduce((n, m) => n + m.points, 0);
        const named = members
          .filter((m) => !m.label.startsWith("Google ") && m.points >= total * 0.25)
          .sort((x, y) => y.points - x.points);
        if (named[0]) return named[0].label;
        const years = members.flatMap((m) => [...m.days]).map((d) => new Date(d * 86_400_000).getUTCFullYear());
        const lo = Math.min(...years);
        const hi = Math.max(...years);
        return lo === hi ? `Google phone ${lo}` : `Google phone ${lo}–${hi}`;
      },
    });
    const records = files.filter((f) => !isSettings(f));
    const bytes = new ByteCounter(totalSize(records));
    let rows = 0;
    for (const f of records) {
      for await (const l of jsonArrayItems<GoogleLocation>(f, "locations", bytes.add)) {
        if ((++rows & 0x3fff) === 0) {
          throwIfAborted(ctx.signal);
          ctx.progress({ phase: "analysing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
        }
        const p = toPoint(l);
        if (!p) {
          a.count("skipped");
          continue;
        }
        a.point(sourceKey(l.deviceTag), labelFor(l.deviceTag, names), p.ts, p.lon, p.lat);
      }
    }
    if (records.length === 0) a.warn("Only Settings.json was found; add Records.json from the same folder.");
    else if (names.size === 0) a.warn("No Settings.json: tracks will be named by Google device number.");
    return a.build();
  },

  async run(files, sink, ctx) {
    const records = files.filter((f) => !isSettings(f));
    const bytes = new ByteCounter(totalSize(records));
    const batches = new Map<string, IngestPoint[]>();
    let rows = 0;
    let buffered = 0;
    const flushAll = async () => {
      for (const [key, batch] of batches) {
        if (batch.length === 0) continue;
        batches.set(key, []);
        await sink.points(key, batch);
      }
      buffered = 0;
    };
    for (const f of records) {
      for await (const l of jsonArrayItems<GoogleLocation>(f, "locations", bytes.add)) {
        if ((++rows & 0x3fff) === 0) {
          throwIfAborted(ctx.signal);
          ctx.progress({ phase: "importing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
        }
        const p = toPoint(l);
        if (!p) {
          sink.rejected("no_position", l.timestamp ?? l.timestampMs);
          continue;
        }
        const key = sourceKey(l.deviceTag);
        let batch = batches.get(key);
        if (!batch) batches.set(key, (batch = []));
        batch.push(p);
        buffered++;
        if (batch.length >= BATCH) {
          batches.set(key, []);
          buffered -= batch.length;
          await sink.points(key, batch);
        } else if (buffered >= MAX_BUFFERED) {
          await flushAll();
        }
      }
    }
    await flushAll();
  },
};
