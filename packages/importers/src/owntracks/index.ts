// OwnTracks recorder store: one-time migration (docs/08-importers.md#owntracks-one-time-migration).
// store/rec/<user>/<device>/YYYY-MM.rec lines: "<ISO ts>\t<tag>\t<json>"; store/waypoints/... → places.
import { createInterface } from "node:readline";
import path from "node:path";
import type { IngestPoint, NetworkType } from "@outside/shared";
import type { Importer, ImportFile, NormalisedPlace } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { ByteCounter, openFile, readJson, throwIfAborted, totalSize } from "../util/files";
import { compact, point, validLatLon } from "../util/geo";

const LINE = /^\d{4}-\d{2}-\d{2}T\S*\t[^\t]*\t\{/;

interface OtLocation {
  _type?: string;
  tst?: number;
  lat?: number;
  lon?: number;
  acc?: number;
  alt?: number;
  vac?: number;
  vel?: number;
  cog?: number;
  batt?: number;
  bs?: number;
  conn?: string;
  t?: string;
  m?: number;
  SSID?: string;
  BSSID?: string;
  tid?: string;
  inregions?: string[];
  created_at?: number;
  source?: string;
}

const NET: Record<string, NetworkType> = { w: "wifi", m: "cell", o: "none" };

/** "…/rec/alice/pixel/2024-01.rec" → { key: "owntracks:alice/pixel", label: "OwnTracks alice/pixel" }. */
export function deviceOf(relPath: string): { key: string; label: string } {
  const parts = relPath.split("/");
  const i = parts.lastIndexOf("rec");
  const [user, device] =
    i >= 0 && parts.length >= i + 4
      ? [parts[i + 1]!, parts[i + 2]!]
      : [parts[parts.length - 3] ?? "owntracks", parts[parts.length - 2] ?? path.posix.basename(relPath, ".rec")];
  return { key: `owntracks:${user}/${device}`, label: `OwnTracks ${user}/${device}` };
}

export function toPoint(o: OtLocation): IngestPoint | null {
  if (o._type !== "location" || typeof o.tst !== "number" || typeof o.lat !== "number" || typeof o.lon !== "number")
    return null;
  if (!validLatLon(o.lat, o.lon)) return null;
  return point({
    ts: o.tst * 1000,
    lat: o.lat,
    lon: o.lon,
    acc: o.acc,
    alt: o.alt,
    vacc: o.vac,
    spd: typeof o.vel === "number" && o.vel >= 0 ? o.vel / 3.6 : undefined, // km/h → m/s
    brg: o.cog,
    batt: o.batt,
    chg: o.bs === 2 || o.bs === 3 ? true : o.bs === 1 ? false : undefined,
    net: o.conn ? NET[o.conn] : undefined,
    extra: compact({
      trigger: o.t,
      monitoring: o.m,
      ssid: o.SSID,
      bssid: o.BSSID,
      tid: o.tid,
      inregions: o.inregions,
      createdAt: o.created_at,
      source: o.source,
    }),
  });
}

async function* locations(f: ImportFile, onBytes: (n: number) => void): AsyncGenerator<OtLocation | null> {
  const rl = createInterface({ input: openFile(f, onBytes), crlfDelay: Infinity });
  for await (const line of rl) {
    const tab = line.indexOf("\t{");
    if (tab < 0) continue;
    const json = line.slice(line.indexOf("{", tab));
    try {
      yield JSON.parse(json) as OtLocation;
    } catch {
      yield null;
    }
  }
}

const isWaypoint = (f: ImportFile): boolean => /\.json$/i.test(f.relPath);

async function waypointPlaces(f: ImportFile): Promise<NormalisedPlace[]> {
  const doc = await readJson<unknown>(f);
  const list = (Array.isArray(doc) ? doc : [doc]) as {
    _type?: string;
    desc?: string;
    lat?: number;
    lon?: number;
    rad?: number;
    tst?: number;
  }[];
  return list
    .filter((w) => w._type === "waypoint" && typeof w.lat === "number" && typeof w.lon === "number")
    .map((w) => ({
      name: w.desc || "OwnTracks region",
      lat: w.lat!,
      lon: w.lon!,
      radiusM: w.rad && w.rad > 0 ? w.rad : null,
      source: "owntracks-waypoint",
      externalIds: compact({ owntracksTst: w.tst !== undefined ? String(w.tst) : undefined }) as Record<string, string>,
      collections: [{ folder: "OwnTracks", collection: "Regions" }],
      // The whole waypoint; `tst` is when the region was created on the phone.
      details: { ...w },
      ts: typeof w.tst === "number" ? w.tst * 1000 : null,
    }));
}

export const owntracks: Importer = {
  id: "owntracks-rec",
  label: "OwnTracks recorder (one-time migration)",
  produces: ["points", "places"],
  sourceType: "phone",
  preset: "owntracks-import",
  howTo: {
    source: "The OwnTracks Recorder's store directory (a point-in-time copy, e.g. zipped from the recorder's volume)",
    files: "store/rec/<user>/<device>/*.rec, plus store/waypoints/ for regions",
    notes: [
      "Each user/device becomes its own track. Speeds are converted from km/h to m/s.",
      "If the recorder also holds history you imported from Google, set “Only from” to the day you started using OwnTracks (or import Google separately and skip the overlap).",
    ],
    verified: false,
  },
  detect(f) {
    if (f.ext === "rec" && LINE.test(f.text)) return 0.95;
    if (f.ext === "json" && /"_type"\s*:\s*"waypoint"/.test(f.text)) return 0.9;
    return 0;
  },
  async analyse(files, ctx) {
    const a = new AnalysisBuilder("phone");
    const recs = files.filter((f) => !isWaypoint(f));
    const bytes = new ByteCounter(totalSize(recs));
    let rows = 0;
    for (const f of recs) {
      const { key, label } = deviceOf(f.relPath);
      a.source(key, label);
      for await (const o of locations(f, bytes.add)) {
        if ((++rows & 0x3fff) === 0) {
          throwIfAborted(ctx.signal);
          ctx.progress({ phase: "analysing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
        }
        const p = o ? toPoint(o) : null;
        if (p) a.point(key, label, p.ts, p.lon, p.lat);
        else if (!o) a.count("skipped");
      }
    }
    for (const f of files.filter(isWaypoint)) a.count("places", (await waypointPlaces(f).catch(() => [])).length);
    return a.build();
  },
  async run(files, sink, ctx) {
    const recs = files.filter((f) => !isWaypoint(f));
    const bytes = new ByteCounter(totalSize(recs));
    let rows = 0;
    for (const f of recs) {
      const { key } = deviceOf(f.relPath);
      let buf: IngestPoint[] = [];
      for await (const o of locations(f, bytes.add)) {
        if ((++rows & 0x3fff) === 0) {
          throwIfAborted(ctx.signal);
          ctx.progress({ phase: "importing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
        }
        if (!o) {
          sink.rejected("bad_json", f.relPath);
          continue;
        }
        const p = toPoint(o);
        if (!p) continue; // transitions, waypoints, cards, lwt…
        buf.push(p);
        if (buf.length >= 5000) {
          await sink.points(key, buf);
          buf = [];
        }
      }
      if (buf.length > 0) await sink.points(key, buf);
    }
    for (const f of files.filter(isWaypoint)) await sink.places(await waypointPlaces(f));
  },
};
