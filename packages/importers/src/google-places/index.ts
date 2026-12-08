// Google places exports: Takeout "Saved" lists (CSV) and Maps "Your places" GeoJSON
// (Saved Places.json, Labeled places.json, Reviews.json). docs/08-importers.md#google-maps-places-google-maps-places
//
// The list CSVs only carry coordinates for dropped pins: a named place's link is just its feature id
// (`data=…!1s0x…:0x<cid>`). Saved Places.json has every saved place's coordinates and CID but no list
// names. So when both are in one import, they're read together and joined on the CID: each saved place
// gets the lists it's in (and only places in no list keep "Saved places").
import path from "node:path";
import { parse } from "csv-parse/sync";
import type { Importer, ImportFile, NormalisedPlace } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { readJson, readText, throwIfAborted } from "../util/files";
import { compact, isNullIsland, parseTime, validLatLon } from "../util/geo";

export const LISTS_GROUP = "Google lists";

/** Coordinates from a Google Maps link, when it has any. */
export function coordsFromMapsUrl(url: string): [number, number] | null {
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, // place data blob
    /\/maps\/search\/(-?\d+(?:\.\d+)?),\s*\+?(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?),\s*\+?(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
  ];
  const decoded = (() => {
    try {
      return decodeURIComponent(url);
    } catch {
      return url;
    }
  })();
  for (const re of patterns) {
    const m = re.exec(decoded);
    if (m) {
      const lat = Number(m[1]);
      const lon = Number(m[2]);
      if (validLatLon(lat, lon)) return [lat, lon];
    }
  }
  return null;
}

/** Google's CID for a place: `?cid=<decimal>`, or the hex after the colon in a feature id (`!1s0x…:0x…`, `ftid=`). */
export function cidFromMapsUrl(url: string): string | null {
  const dec = /[?&]cid=(\d+)/.exec(url);
  if (dec) return dec[1]!;
  const hex = /(?:!1s|[?&]ftid=)0x[0-9a-f]+:0x([0-9a-f]+)/i.exec(url);
  if (!hex) return null;
  const cid = BigInt(`0x${hex[1]}`);
  return cid > 0n ? cid.toString() : null;
}

// ---------------------------------------------------------------------------------------------
// Saved lists (CSV)

interface ListRow {
  Title?: string;
  Note?: string;
  URL?: string;
  Tags?: string;
  Comment?: string;
}

const HEADER = /^Title,Note,URL/m;

/** Parse one saved-list CSV: an optional list-name line, the header, then rows. */
export function parseSavedList(text: string, fallbackName: string): { list: string; rows: ListRow[] } {
  const body = text.replace(/^\uFEFF/, "");
  const at = body.search(HEADER);
  const pre = at > 0 ? body.slice(0, at).trim() : "";
  const list = pre.split(/\r?\n/)[0]?.trim() || fallbackName;
  const rows = parse(at >= 0 ? body.slice(at) : body, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
  }) as ListRow[];
  return { list, rows: rows.filter((r) => r.Title || r.URL) };
}

function listPlace(r: ListRow, list: string): NormalisedPlace | { unresolved: string } {
  const url = r.URL ?? "";
  const c = url ? coordsFromMapsUrl(url) : null;
  const title = r.Title?.trim() || "Saved place";
  if (!c) return { unresolved: url ? "the Google Maps link has no coordinates" : "no link or coordinates" };
  if (isNullIsland(c[0], c[1])) return { unresolved: "location is 0,0" };
  const notes = [r.Note, r.Comment].filter((x) => x && x.trim()).join("\n\n");
  return {
    name: title,
    notes: notes || null,
    lat: c[0],
    lon: c[1],
    source: "google-saved",
    externalIds: compact({ googleMapsUrl: url, googleCid: cidFromMapsUrl(url) ?? undefined }) as Record<string, string>,
    collections: [{ folder: LISTS_GROUP, collection: list }],
    // The whole row (every column, Tags included) and which list it came from. The CSVs carry no dates.
    details: listRowDetails(r, list),
  };
}

const listRowDetails = (r: ListRow, list: string): Record<string, unknown> => ({ list, ...r });

export const googleSavedLists: Importer = {
  id: "google-saved-lists",
  label: "Google saved lists (CSV)",
  produces: ["places"],
  sourceType: "import",
  howTo: {
    source: "Google Takeout → Saved (“Collections of saved links … from Google Search and Maps”)",
    files: "One CSV per list, e.g. “Want to go.csv”, “Default list.csv”",
    notes: [
      "Each list becomes a collection in the “Google lists” folder; a place saved in several lists is in each of them.",
      "Rows whose link has no coordinates (e.g. a link to a business page) can't be placed and are listed after the import.",
    ],
    verified: true,
  },
  detect(f) {
    if (f.ext !== "csv") return 0;
    return HEADER.test(f.text) ? 0.95 : 0;
  },
  async analyse(files) {
    const a = new AnalysisBuilder("import");
    for (const f of files) {
      const { list, rows } = parseSavedList(await readText(f), path.posix.basename(f.relPath, ".csv"));
      let placed = 0;
      for (const r of rows) {
        const p = listPlace(r, list);
        if ("unresolved" in p) a.count("unresolved");
        else {
          placed++;
          a.count("places");
        }
      }
      if (rows.length > 0 && placed === 0) a.warn(`“${list}” has no rows with coordinates.`);
    }
    return a.build();
  },
  async run(files, sink, ctx) {
    for (const f of files) {
      throwIfAborted(ctx.signal);
      const { list, rows } = parseSavedList(await readText(f), path.posix.basename(f.relPath, ".csv"));
      const places: NormalisedPlace[] = [];
      for (const r of rows) {
        const p = listPlace(r, list);
        if ("unresolved" in p) sink.unresolved(`${list}: ${r.Title || r.URL || "row"}`, p.unresolved);
        else places.push(p);
      }
      await sink.places(places);
    }
  },
};

// ---------------------------------------------------------------------------------------------
// Maps "Your places" GeoJSON

interface PlaceFeature {
  geometry?: { type?: string; coordinates?: number[] };
  properties?: Record<string, unknown>;
}

type Kind = "saved" | "labeled" | "review";

const kindOf = (relPath: string): Kind =>
  /label/i.test(relPath) ? "labeled" : /review/i.test(relPath) ? "review" : "saved";

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Handles both the older ("Title", "Location") and newer ("location", "google_maps_url") property names. */
export function mapsPlace(f: PlaceFeature, kind: Kind): NormalisedPlace | { unresolved: string; label: string } {
  const p = obj(f.properties);
  const loc = { ...obj(p.Location), ...obj(p.location) };
  const geo = obj(loc["Geo Coordinates"]);
  const url = str(p["Google Maps URL"]) ?? str(p.google_maps_url);
  const name =
    str(loc.name) ?? str(loc["Business Name"]) ?? str(p.Title) ?? str(p.name) ?? str(loc.address) ?? str(loc.Address);
  const address = str(loc.address) ?? str(loc.Address) ?? str(p.address);
  let lon = f.geometry?.coordinates?.[0];
  let lat = f.geometry?.coordinates?.[1];
  if ((lon === undefined || lat === undefined || (lon === 0 && lat === 0)) && geo.Latitude !== undefined) {
    lat = Number(geo.Latitude);
    lon = Number(geo.Longitude);
  }
  if ((lon === undefined || lat === undefined || (lon === 0 && lat === 0)) && url) {
    const c = coordsFromMapsUrl(url);
    if (c) [lat, lon] = c;
  }
  const label = name ?? url ?? "place";
  if (lat === undefined || lon === undefined || !validLatLon(lat, lon)) return { unresolved: "no coordinates", label };
  if (isNullIsland(lat, lon)) return { unresolved: "location is 0,0", label };

  const review = str(p["Review Comment"]) ?? str(p.review_text_published);
  const rating = p["Star Rating"] ?? p.five_star_rating_published;
  const notes = [address !== name ? address : undefined, str(p.Comment), review].filter(Boolean).join("\n\n");
  const collection = kind === "labeled" ? "Labeled places" : kind === "review" ? "Reviews" : "Saved places";
  return {
    // Every property as Google wrote it, and the date it gives (saved / reviewed / labelled).
    details: p,
    ts: placeTime(p),
    name: name ?? "Saved place",
    notes: notes || null,
    lat,
    lon,
    source: kind === "labeled" ? "google-labeled" : kind === "review" ? "google-review" : "google-saved",
    externalIds: compact({
      googleMapsUrl: url,
      googleCid: url ? (cidFromMapsUrl(url) ?? undefined) : undefined,
      rating: rating !== undefined ? String(rating) : undefined,
    }) as Record<string, string>,
    collections: [{ folder: "Google Maps", collection }],
  };
}

/** The date Google gives a saved place or review (newer exports: `date`; older: `Published`, `Updated`). */
const placeTime = (p: Record<string, unknown>): number | null =>
  parseTime(p.date) ?? parseTime(p.Published) ?? parseTime(p.Updated);

async function features(f: ImportFile): Promise<PlaceFeature[]> {
  const doc = await readJson<{ features?: PlaceFeature[] }>(f);
  return Array.isArray(doc.features) ? doc.features : [];
}

const isListCsv = (f: { ext: string; text: string }) => f.ext === "csv" && HEADER.test(f.text);
const isPlacesJson = (f: { ext: string; text: string; relPath: string }) =>
  (f.ext === "json" || f.ext === "geojson") &&
  /"FeatureCollection"/.test(f.text) &&
  (/Google Maps URL|google_maps_url/.test(f.text) || /(saved places|labeled places|reviews)\.json$/i.test(f.relPath));

/** Join key between a saved place and a list row: the CID, else (dropped pins) the spot to ~10 m. */
const pinKey = (lat: number, lon: number) => `pt:${lat.toFixed(4)},${lon.toFixed(4)}`;

interface PlacesResult {
  places: NormalisedPlace[];
  unresolved: { label: string; reason: string }[];
  warnings: string[];
}

/**
 * Read "Your places" GeoJSON and any saved-list CSVs together (see the top of this file). Saved places
 * that are in a list go into that list's collection (several lists, several collections) instead of "Saved places", and
 * list rows without coordinates take them from the saved place with the same CID.
 */
export async function readGooglePlaces(files: ImportFile[], signal?: AbortSignal): Promise<PlacesResult> {
  const out: PlacesResult = { places: [], unresolved: [], warnings: [] };
  const csvs = files.filter((f) => f.relPath.toLowerCase().endsWith(".csv"));
  const jsons = files.filter((f) => !csvs.includes(f));

  // 1. Your places. Saved places wait for the lists; reviews and labeled places go straight out.
  const saved = new Map<
    string,
    { place: NormalisedPlace | null; props: Record<string, unknown>; label: string; reason?: string }
  >();
  const coordsByCid = new Map<string, [number, number]>();
  for (const f of jsons) {
    if (signal) throwIfAborted(signal);
    const kind = kindOf(f.relPath);
    for (const feat of await features(f)) {
      const r = mapsPlace(feat, kind);
      const p = obj(feat.properties);
      const url = str(p["Google Maps URL"]) ?? str(p.google_maps_url);
      const cid = "unresolved" in r ? (url ? cidFromMapsUrl(url) : null) : (r.externalIds?.googleCid ?? null);
      if (!("unresolved" in r) && cid) coordsByCid.set(cid, [r.lat, r.lon]);
      const key = cid ?? ("unresolved" in r ? null : pinKey(r.lat, r.lon));
      if (kind === "saved" && key)
        saved.set(
          key,
          "unresolved" in r
            ? { place: null, props: p, label: r.label, reason: r.unresolved }
            : { place: r, props: p, label: r.name },
        );
      else if ("unresolved" in r) out.unresolved.push({ label: r.label, reason: r.unresolved });
      else out.places.push(r);
    }
  }

  // 2. Lists. A row whose place is saved above only adds its list to that place.
  const listsOf = new Map<
    string,
    { lists: string[]; notes: string[]; rows: Record<string, unknown>[]; coords: [number, number] | null }
  >();
  for (const f of csvs) {
    if (signal) throwIfAborted(signal);
    const { list, rows } = parseSavedList(await readText(f), path.posix.basename(f.relPath, ".csv"));
    let placed = 0;
    for (const r of rows) {
      const url = r.URL ?? "";
      const cid = url ? cidFromMapsUrl(url) : null;
      const at = url ? coordsFromMapsUrl(url) : null;
      const key = cid ?? (at ? pinKey(at[0], at[1]) : null);
      const s = key ? saved.get(key) : undefined;
      if (key && s) {
        const e = listsOf.get(key) ?? { lists: [], notes: [], rows: [], coords: null };
        if (!e.lists.includes(list)) e.lists.push(list);
        e.rows.push(listRowDetails(r, list));
        for (const n of [r.Note, r.Comment]) if (n?.trim() && !e.notes.includes(n.trim())) e.notes.push(n.trim());
        if (at && !isNullIsland(at[0], at[1])) e.coords ??= at;
        listsOf.set(key, e);
        if (s.place || e.coords) placed++;
        continue;
      }
      let p = listPlace(r, list);
      // No coordinates in the link, but a review or labeled place has this CID.
      const known = cid ? coordsByCid.get(cid) : undefined;
      if ("unresolved" in p && known)
        p = listPlace({ ...r, URL: `https://www.google.com/maps/search/${known[0]},${known[1]}` }, list);
      if ("unresolved" in p)
        out.unresolved.push({ label: `${list}: ${r.Title || r.URL || "row"}`, reason: p.unresolved });
      else {
        if (cid) p.externalIds = { ...p.externalIds, googleMapsUrl: url, googleCid: cid };
        out.places.push(p);
        placed++;
      }
    }
    if (rows.length > 0 && placed === 0) out.warnings.push(`“${list}” has no rows with coordinates.`);
  }

  // 3. Saved places, now with their lists.
  for (const [key, s] of saved) {
    const e = listsOf.get(key);
    const base = s.place ?? (e?.coords ? { name: s.label, lat: e.coords[0], lon: e.coords[1] } : null);
    if (!base) {
      out.unresolved.push({ label: s.label, reason: s.reason ?? "no coordinates" });
      continue;
    }
    const notes = [s.place?.notes, ...(e?.notes ?? [])].filter(Boolean).join("\n\n");
    out.places.push({
      ...(s.place ?? { source: "google-saved", externalIds: key.startsWith("pt:") ? {} : { googleCid: key } }),
      ...base,
      notes: notes || null,
      collections: e
        ? e.lists.map((collection) => ({ folder: LISTS_GROUP, collection }))
        : [{ folder: "Google Maps", collection: "Saved places" }],
      // Saved Places.json's properties, plus each list row that matched it.
      details: { ...s.props, ...(e ? { lists: e.rows } : {}) },
      ts: placeTime(s.props),
    } as NormalisedPlace);
  }
  return out;
}

export const googleMapsPlaces: Importer = {
  id: "google-maps-places",
  label: "Google Maps saved, labeled & reviewed places",
  produces: ["places"],
  sourceType: "import",
  howTo: {
    source: "Google Takeout → Maps (your places), plus Saved (your lists) in the same import",
    files: "Saved Places.json, Labeled places.json, Reviews.json, and the lists' CSVs",
    notes: [
      "Reviews and labeled places go into the “Reviews” and “Labeled places” collections in the “Google Maps” folder.",
      "Import Saved Places.json together with your Saved lists: list rows for named places have no coordinates of their own and take them from it, and each saved place goes into its lists' collections. Saved places in no list go into “Saved places”.",
    ],
    verified: false,
  },
  detect(f, all) {
    // List CSVs join this section when there is a Saved Places.json to take coordinates from.
    if (isListCsv(f)) return all.some(isPlacesJson) ? 0.96 : 0;
    if (f.ext !== "json" && f.ext !== "geojson") return 0;
    if (!/"FeatureCollection"/.test(f.text)) return 0;
    if (/Google Maps URL|google_maps_url/.test(f.text)) return 0.9;
    if (/(saved places|labeled places|reviews)\.json$/i.test(f.relPath)) return 0.8;
    return 0;
  },
  async analyse(files) {
    const a = new AnalysisBuilder("import");
    const r = await readGooglePlaces(files);
    a.count("places", r.places.length);
    if (r.unresolved.length) a.count("unresolved", r.unresolved.length);
    for (const w of r.warnings) a.warn(w);
    return a.build();
  },
  async run(files, sink, ctx) {
    const r = await readGooglePlaces(files, ctx.signal);
    for (const u of r.unresolved) sink.unresolved(u.label, u.reason);
    await sink.places(r.places);
  },
};
