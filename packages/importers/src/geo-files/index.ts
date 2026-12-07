// Generic geo files: KML/KMZ (incl. Google My Maps), GeoJSON and CSV point logs.
// docs/08-importers.md#generic-geo-files
import path from "node:path";
import type { IngestPoint } from "@outside/shared";
import { parse as csvParse } from "csv-parse";
import type { GeoFeature, GeoGeometry, Importer, ImportFile, MapRequestItem, NormalisedPlace } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { ByteCounter, openFile, throwIfAborted, totalSize } from "../util/files";
import { parseTime, point, validLatLon } from "../util/geo";
import { jsonArrayItems } from "../util/json";
import { readZipEntries } from "../util/zip";
import { child, descendants, find, kids, parseXmlFile, parseXmlString, textOf, type XmlNode } from "../util/xml";

const title = (f: ImportFile): string =>
  path.posix.basename(f.relPath).replace(/\.(kml|kmz|geojson|json|csv)(\.gz)?$/i, "");
const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "file";

// ---------------------------------------------------------------------------------------------
// KML / KMZ

const stripHtml = (s: string | undefined): string | undefined => {
  const t = s
    ?.replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();
  return t ? t : undefined;
};

/** "lon,lat[,alt] lon,lat[,alt] …" → [[lon, lat], …]. */
function kmlCoords(s: string | undefined): [number, number][] {
  const out: [number, number][] = [];
  for (const tuple of (s ?? "").trim().split(/\s+/)) {
    const [lon, lat] = tuple.split(",").map(Number);
    if (lon !== undefined && lat !== undefined && validLatLon(lat, lon)) out.push([lon, lat]);
  }
  return out;
}

/** KML aabbggrr → #rrggbb; My Maps also puts the colour in style ids ("icon-503-DB4436-nodesc"). */
function styleColors(root: XmlNode): Map<string, string> {
  const colors = new Map<string, string>();
  for (const st of descendants(root, "Style")) {
    const c = textOf(
      find(child(st, "LineStyle"), "color") ??
        find(child(st, "PolyStyle"), "color") ??
        find(child(st, "IconStyle"), "color"),
    );
    if (st.attrs.id && c && /^[0-9a-f]{8}$/i.test(c))
      colors.set(st.attrs.id, `#${c.slice(6, 8)}${c.slice(4, 6)}${c.slice(2, 4)}`);
  }
  return colors;
}

function colorFor(styleUrl: string | undefined, colors: Map<string, string>): string | undefined {
  if (!styleUrl) return undefined;
  const id = styleUrl.replace(/^#/, "");
  const fromId = /-([0-9A-F]{6})(-|$)/i.exec(id)?.[1];
  return colors.get(id) ?? colors.get(`${id}-normal`) ?? (fromId ? `#${fromId}` : undefined);
}

function geometries(pm: XmlNode): GeoGeometry[] {
  const out: GeoGeometry[] = [];
  const visit = (n: XmlNode) => {
    for (const g of n.children) {
      if (g.name === "Point") {
        const c = kmlCoords(textOf(g, "coordinates"));
        if (c[0]) out.push({ type: "Point", coordinates: c[0] });
      } else if (g.name === "LineString") {
        const c = kmlCoords(textOf(g, "coordinates"));
        if (c.length >= 2) out.push({ type: "LineString", coordinates: c });
      } else if (g.name === "Polygon") {
        const rings = [child(g, "outerBoundaryIs"), ...kids(g, "innerBoundaryIs")]
          .map((b) => kmlCoords(textOf(find(b, "LinearRing"), "coordinates")))
          .filter((r) => r.length >= 4);
        if (rings.length > 0) out.push({ type: "Polygon", coordinates: rings });
      } else if (g.name === "MultiGeometry") visit(g);
    }
  };
  visit(pm);
  return out;
}

/** gx:Track: parallel <when> and <gx:coord "lon lat alt"> lists. */
function trackPoints(pm: XmlNode): IngestPoint[] {
  const out: IngestPoint[] = [];
  for (const trk of descendants(pm, "Track")) {
    const whens = kids(trk, "when").map((w) => parseTime(textOf(w)));
    const coords = kids(trk, "coord").map((c) => (textOf(c) ?? "").split(/\s+/).map(Number));
    whens.forEach((ts, i) => {
      const [lon, lat, alt] = coords[i] ?? [];
      if (ts !== null && lon !== undefined && lat !== undefined && validLatLon(lat, lon))
        out.push(point({ ts, lat, lon, alt, src: "gps" }));
    });
  }
  return out;
}

interface KmlDoc {
  name: string;
  features: GeoFeature[];
  places: NormalisedPlace[];
  points: IngestPoint[];
}

export async function parseKml(f: ImportFile, pointsAsPlaces: boolean): Promise<KmlDoc> {
  let root: XmlNode;
  if (/\.kmz$/i.test(f.relPath)) {
    const entries = await readZipEntries(f.absPath, /\.kml$/i);
    const kml = entries.get("doc.kml") ?? [...entries.values()][0];
    if (!kml) throw new Error("No .kml inside the .kmz");
    root = parseXmlString(kml.toString("utf8"));
  } else root = await parseXmlFile(f);
  const doc = find(root, "Document") ?? root;
  const name = textOf(doc, "name") ?? title(f);
  const colors = styleColors(root);
  const out: KmlDoc = { name, features: [], places: [], points: [] };

  const walk = (n: XmlNode, folder: string | undefined) => {
    for (const c of n.children) {
      if (c.name === "Folder" || c.name === "Document") walk(c, textOf(c, "name") ?? folder);
      else if (c.name === "Placemark") {
        const pmName = textOf(c, "name");
        const description = stripHtml(textOf(c, "description"));
        const extended: Record<string, unknown> = {};
        for (const d of descendants(c, "Data")) if (d.attrs.name) extended[d.attrs.name] = textOf(d, "value");
        for (const d of descendants(c, "SimpleData")) if (d.attrs.name) extended[d.attrs.name] = textOf(d);
        const props = {
          ...extended,
          name: pmName,
          description,
          folder,
          color: colorFor(textOf(c, "styleUrl"), colors),
        };
        for (const k of Object.keys(props))
          if (props[k as keyof typeof props] === undefined) delete props[k as keyof typeof props];
        const timed = trackPoints(c);
        if (timed.length > 0) out.points.push(...timed);
        for (const g of geometries(c)) {
          if (g.type === "Point" && pointsAsPlaces) {
            const [lon, lat] = g.coordinates as [number, number];
            out.places.push({
              name: pmName ?? "Pin",
              notes: description ?? null,
              lat,
              lon,
              source: "kml",
              tags: [{ group: "My Maps", tag: name }],
              // Everything the placemark carried (its extended data, folder, style colour).
              details: { ...props },
            });
          } else out.features.push({ geometry: g, properties: props });
        }
      }
    }
  };
  walk(doc, undefined);
  return out;
}

export const kml: Importer = {
  id: "kml",
  label: "KML / KMZ (Google My Maps, Google Earth)",
  produces: ["features", "places", "points"],
  sourceType: "import",
  howTo: {
    source: "Google Takeout → Maps (My Maps), Google Earth, most mapping apps",
    files: ".kml or .kmz files (one per map)",
    notes: [
      "Each file becomes an overlay layer named after the map; pins, lines and areas keep their names, descriptions and colours.",
      "Choose “Places” to turn the pins into places instead, tagged with the map's name.",
      "Timed tracks (gx:Track) become track points.",
    ],
    verified: true,
  },
  options: [
    {
      key: "pointsAs",
      label: "Pins become",
      type: "enum",
      values: [
        { value: "layer", label: "Overlay layer features" },
        { value: "places", label: "Places" },
      ],
      default: "layer",
    },
    {
      key: "maps",
      label: "Maps",
      type: "enum",
      values: [
        { value: "perFile", label: "One map per file" },
        { value: "combined", label: "One map for all files" },
        { value: "none", label: "Don't create maps" },
      ],
      default: "perFile",
      help: "Each map holds the file's layer (and its pins, if they become places).",
    },
  ],
  detect: (f) => (f.ext === "kmz" ? 0.9 : f.ext === "kml" || /<kml[\s>]/.test(f.text) ? 0.9 : 0),
  async analyse(files, ctx) {
    const a = new AnalysisBuilder("import");
    for (const f of files) {
      throwIfAborted(ctx.signal);
      try {
        const d = await parseKml(f, false);
        a.count("features", d.features.length);
        for (const p of d.points) a.point(`kml:${slug(d.name)}`, d.name, p.ts, p.lon, p.lat);
      } catch (err) {
        a.count("skipped");
        a.warn(`${f.relPath}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return a.build();
  },
  async run(files, sink, ctx) {
    const mode = ctx.options.maps ?? "perFile";
    const combined: MapRequestItem[] = [];
    const names: string[] = [];
    for (const f of files) {
      throwIfAborted(ctx.signal);
      let d: KmlDoc;
      try {
        d = await parseKml(f, ctx.options.pointsAs === "places");
      } catch (err) {
        sink.rejected("unreadable_file", `${f.relPath}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (d.features.length > 0) await sink.features(d.name, d.features);
      if (d.places.length > 0) await sink.places(d.places);
      if (d.points.length > 0) await sink.points(`kml:${slug(d.name)}`, d.points);
      const items: MapRequestItem[] = [
        ...(d.features.length > 0 ? [{ kind: "layer" as const, layerName: d.name }] : []),
        ...(d.places.length > 0 ? [{ kind: "tag" as const, group: "My Maps", tag: d.name }] : []),
      ];
      if (items.length === 0) continue;
      if (mode === "perFile") await sink.map(d.name, items);
      else if (mode === "combined") {
        combined.push(...items);
        names.push(d.name);
      }
    }
    if (mode === "combined" && combined.length > 0) {
      await sink.map(names.length === 1 ? names[0]! : `${names[0]} and ${names.length - 1} more`, combined);
    }
  },
};

// ---------------------------------------------------------------------------------------------
// GeoJSON

const TIME_KEYS = ["time", "timestamp", "ts", "datetime", "date", "recorded_at", "created_at"];

interface JsonFeature {
  type?: string;
  geometry?: GeoGeometry | null;
  properties?: Record<string, unknown> | null;
}

function featureTime(f: JsonFeature, key: string): number | null {
  const props = f.properties ?? {};
  const k = key || TIME_KEYS.find((t) => props[t] !== undefined);
  return k ? parseTime(props[k]) : null;
}

export const geojson: Importer = {
  id: "geojson",
  label: "GeoJSON",
  produces: ["features", "points"],
  sourceType: "import",
  howTo: {
    source: "GIS tools (QGIS, geojson.io), overpass-turbo, many logger apps",
    files: ".geojson (or .json) FeatureCollections",
    notes: [
      "By default everything becomes an overlay layer. Choose “Track points” for point features with a time property.",
    ],
    verified: false,
  },
  options: [
    {
      key: "as",
      label: "Import as",
      type: "enum",
      values: [
        { value: "layer", label: "Overlay layer" },
        { value: "points", label: "Track points (timed point features)" },
      ],
      default: "layer",
    },
    {
      key: "timeProperty",
      label: "Time property",
      type: "string",
      default: "",
      help: "Blank = time, timestamp, ts, date…",
    },
  ],
  detect: (f) =>
    f.ext === "geojson" ? 0.9 : f.ext === "json" && /"type"\s*:\s*"FeatureCollection"/.test(f.text) ? 0.6 : 0,
  async analyse(files, ctx) {
    const a = new AnalysisBuilder("import");
    const bytes = new ByteCounter(totalSize(files));
    for (const f of files) {
      const key = `geojson:${slug(title(f))}`;
      for await (const feat of jsonArrayItems<JsonFeature>(f, "features", bytes.add)) {
        throwIfAborted(ctx.signal);
        a.count("features");
        const ts = feat.geometry?.type === "Point" ? featureTime(feat, "") : null;
        const [lon, lat] = (feat.geometry?.coordinates as number[] | undefined) ?? [];
        if (ts !== null && lon !== undefined && lat !== undefined) a.point(key, title(f), ts, lon, lat);
      }
    }
    return a.build();
  },
  async run(files, sink, ctx) {
    const asPoints = ctx.options.as === "points";
    const timeKey = typeof ctx.options.timeProperty === "string" ? ctx.options.timeProperty.trim() : "";
    for (const f of files) {
      const key = `geojson:${slug(title(f))}`;
      let feats: GeoFeature[] = [];
      let pts: IngestPoint[] = [];
      for await (const feat of jsonArrayItems<JsonFeature>(f, "features")) {
        throwIfAborted(ctx.signal);
        if (!feat.geometry) continue;
        const ts = asPoints && feat.geometry.type === "Point" ? featureTime(feat, timeKey) : null;
        const [lon, lat] = (feat.geometry.coordinates as number[] | undefined) ?? [];
        if (ts !== null && lon !== undefined && lat !== undefined && validLatLon(lat, lon)) {
          const p = feat.properties ?? {};
          pts.push(point({ ts, lat, lon, acc: p.accuracy ?? p.acc, alt: p.altitude ?? p.ele ?? p.alt, spd: p.speed }));
        } else feats.push({ geometry: feat.geometry, properties: feat.properties ?? {} });
        if (pts.length >= 5000) {
          await sink.points(key, pts);
          pts = [];
        }
        if (feats.length >= 500) {
          await sink.features(title(f), feats);
          feats = [];
        }
      }
      if (pts.length > 0) await sink.points(key, pts);
      if (feats.length > 0) await sink.features(title(f), feats);
    }
  },
};

// ---------------------------------------------------------------------------------------------
// CSV point logs

const LAT = ["lat", "latitude"];
const LON = ["lon", "lng", "long", "longitude"];
const TIME = ["time", "timestamp", "ts", "datetime", "date_time", "date", "utc", "recorded_at"];

function headerColumns(text: string): string[] {
  const first = text.split(/\r?\n/)[0] ?? "";
  return first.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, "").toLowerCase());
}

const pick = (cols: string[], want: string[], chosen: unknown): string | undefined => {
  if (typeof chosen === "string" && chosen.trim() !== "") return chosen.trim().toLowerCase();
  return want.find((w) => cols.includes(w));
};

async function* csvRows(f: ImportFile, onBytes?: (n: number) => void): AsyncGenerator<Record<string, string>> {
  const parser = openFile(f, onBytes).pipe(
    csvParse({
      columns: (h: string[]) => h.map((c) => c.trim().toLowerCase()),
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
      delimiter: [",", ";", "\t"],
    }),
  );
  for await (const r of parser) yield r as Record<string, string>;
}

function csvTime(v: string | undefined, unit: unknown): number | null {
  if (v === undefined || v === "") return null;
  if (/^\d+(\.\d+)?$/.test(v)) {
    const n = Number(v);
    const seconds = unit === "s" || (unit !== "ms" && n < 1e11);
    return Math.round(seconds ? n * 1000 : n);
  }
  return parseTime(v);
}

export const csvPoints: Importer = {
  id: "csv-points",
  label: "CSV point log",
  produces: ["points"],
  sourceType: "import",
  howTo: {
    source: "GPS loggers and spreadsheets",
    files: ".csv with latitude, longitude and time columns (other columns like accuracy, altitude, speed are optional)",
    notes: [
      "Columns are found by name (lat/latitude, lon/lng/longitude, time/timestamp/date); override them in the options.",
    ],
    verified: false,
  },
  options: [
    { key: "timeColumn", label: "Time column", type: "string", default: "", help: "Blank = detect" },
    { key: "latColumn", label: "Latitude column", type: "string", default: "" },
    { key: "lonColumn", label: "Longitude column", type: "string", default: "" },
    {
      key: "timeUnit",
      label: "Numeric times are",
      type: "enum",
      values: [
        { value: "auto", label: "Detect" },
        { value: "s", label: "Seconds" },
        { value: "ms", label: "Milliseconds" },
      ],
      default: "auto",
    },
  ],
  detect(f) {
    if (f.ext !== "csv") return 0;
    const cols = headerColumns(f.text);
    return LAT.some((c) => cols.includes(c)) && LON.some((c) => cols.includes(c)) && TIME.some((c) => cols.includes(c))
      ? 0.7
      : 0;
  },
  async analyse(files, ctx) {
    const a = new AnalysisBuilder("import");
    const bytes = new ByteCounter(totalSize(files));
    for (const f of files) {
      const key = `csv:${slug(title(f))}`;
      let latC: string | undefined;
      let lonC: string | undefined;
      let tC: string | undefined;
      for await (const r of csvRows(f, bytes.add)) {
        throwIfAborted(ctx.signal);
        if (latC === undefined) {
          const keys = Object.keys(r);
          latC = pick(keys, LAT, undefined);
          lonC = pick(keys, LON, undefined);
          tC = pick(keys, TIME, undefined);
          if (!latC || !lonC || !tC) {
            a.warn(`${f.relPath}: couldn't find latitude, longitude and time columns`);
            break;
          }
        }
        const lat = Number(r[latC]);
        const lon = Number(r[lonC!]);
        const ts = csvTime(r[tC!], "auto");
        if (ts === null || !validLatLon(lat, lon)) a.count("skipped");
        else a.point(key, title(f), ts, lon, lat);
      }
    }
    return a.build();
  },
  async run(files, sink, ctx) {
    for (const f of files) {
      const key = `csv:${slug(title(f))}`;
      let cols: { lat: string; lon: string; t: string } | null = null;
      let buf: IngestPoint[] = [];
      for await (const r of csvRows(f)) {
        throwIfAborted(ctx.signal);
        if (!cols) {
          const keys = Object.keys(r);
          const lat = pick(keys, LAT, ctx.options.latColumn);
          const lon = pick(keys, LON, ctx.options.lonColumn);
          const t = pick(keys, TIME, ctx.options.timeColumn);
          if (!lat || !lon || !t) {
            sink.rejected("missing_columns", f.relPath);
            break;
          }
          cols = { lat, lon, t };
        }
        const lat = Number(r[cols.lat]);
        const lon = Number(r[cols.lon]);
        const ts = csvTime(r[cols.t], ctx.options.timeUnit);
        if (ts === null || !validLatLon(lat, lon)) {
          sink.rejected("bad_row", JSON.stringify(r).slice(0, 120));
          continue;
        }
        buf.push(
          point({
            ts,
            lat,
            lon,
            acc: r.accuracy ?? r.acc ?? r.hdop,
            alt: r.altitude ?? r.alt ?? r.elevation ?? r.ele,
            spd: r.speed ?? r.spd,
            brg: r.bearing ?? r.course ?? r.heading,
            batt: r.battery ?? r.batt,
          }),
        );
        if (buf.length >= 5000) {
          await sink.points(key, buf);
          buf = [];
        }
      }
      if (buf.length > 0) await sink.points(key, buf);
    }
  },
};
