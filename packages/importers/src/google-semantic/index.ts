// Google Takeout "Semantic Location History/<YYYY>/<YYYY>_<MONTH>.json": visits and trips.
// docs/08-importers.md#google-takeout-semantic-location-history-google-semantic
import type { IngestPoint } from "@outside/shared";
import { sourceKey } from "../google-records";
import type { Importer, ImportFile, NormalisedPlace, NormalisedSegment } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { ByteCounter, readJson, throwIfAborted, totalSize } from "../util/files";
import { compact, point, parseTime } from "../util/geo";
import { addressName, e7LonLat, googleMode, lineGeom, pointGeom, semanticLabel, type E7 } from "../util/google";

interface Location extends E7 {
  placeId?: string;
  address?: string;
  name?: string;
  semanticType?: string;
  sourceInfo?: { deviceTag?: number };
  locationConfidence?: number;
}

interface PlaceVisit {
  location?: Location;
  duration?: { startTimestamp?: string; endTimestamp?: string; startTimestampMs?: string; endTimestampMs?: string };
  centerLatE7?: number;
  centerLngE7?: number;
  placeConfidence?: string;
  visitConfidence?: number;
  editConfirmationStatus?: string;
  placeVisitType?: string;
  placeVisitImportance?: string;
  childVisits?: PlaceVisit[];
}

interface ActivitySegment {
  startLocation?: Location;
  endLocation?: Location;
  duration?: PlaceVisit["duration"];
  distance?: number;
  activityType?: string;
  confidence?: string;
  activities?: { activityType?: string; probability?: number }[];
  waypointPath?: { waypoints?: E7[]; distanceMeters?: number; travelMode?: string; source?: string };
  simplifiedRawPath?: { points?: (E7 & { timestamp?: string; timestampMs?: string; accuracyMeters?: number })[] };
  transitPath?: { name?: string; hexRgbColor?: string; transitStops?: { name?: string }[] };
  parkingEvent?: { location?: E7 & { accuracyMetres?: number }; timestamp?: string };
  editConfirmationStatus?: string;
}

interface MonthFile {
  timelineObjects?: ({ placeVisit?: PlaceVisit } & { activitySegment?: ActivitySegment })[];
}

const times = (d: PlaceVisit["duration"]): [number, number] | null => {
  const s = parseTime(d?.startTimestamp ?? d?.startTimestampMs);
  const e = parseTime(d?.endTimestamp ?? d?.endTimestampMs);
  return s === null || e === null ? null : [s, e];
};

const tagKey = (l: Location | undefined): string | null =>
  typeof l?.sourceInfo?.deviceTag === "number" ? sourceKey(l.sourceInfo.deviceTag) : null;

export function visitPlace(v: PlaceVisit): NormalisedPlace | null {
  const l = v.location;
  const c = e7LonLat(l) ?? e7LonLat({ latE7: v.centerLatE7, lngE7: v.centerLngE7 });
  if (!l || !c) return null;
  const name = l.name ?? semanticLabel(l.semanticType) ?? addressName(l.address) ?? "Visited place";
  return {
    name,
    notes: l.address && l.address !== name ? l.address : null,
    lon: c[0],
    lat: c[1],
    source: "google-visit",
    externalIds: compact({ googlePlaceId: l.placeId, googleSemanticType: l.semanticType }) as Record<string, string>,
    // Google's whole location record (address, confidence, source info…); visit times live on the visits.
    details: { ...l },
  };
}

export function visitSegment(v: PlaceVisit, withPlace: boolean): NormalisedSegment | null {
  const t = times(v.duration);
  const c = e7LonLat(v.location) ?? e7LonLat({ latE7: v.centerLatE7, lngE7: v.centerLngE7 });
  if (!t || !c) return null;
  return {
    kind: "stay",
    startTs: t[0],
    endTs: t[1],
    geom: pointGeom(c),
    place: withPlace ? visitPlace(v) : null,
    modeConfidence: v.visitConfidence ?? null,
    stats: compact({
      placeConfidence: v.placeConfidence,
      edit: v.editConfirmationStatus,
      importance: v.placeVisitImportance,
      childVisits: v.childVisits?.length
        ? v.childVisits.slice(0, 20).map((c) => compact({ name: c.location?.name, placeId: c.location?.placeId }))
        : undefined,
    }),
  };
}

export function activitySegment(a: ActivitySegment): NormalisedSegment | null {
  const t = times(a.duration);
  if (!t) return null;
  const start = e7LonLat(a.startLocation);
  const end = e7LonLat(a.endLocation);
  // Prefer the timed raw path, then the inferred waypoints, then just start → end.
  const raw = (a.simplifiedRawPath?.points ?? []).map(e7LonLat).filter((c): c is [number, number] => c !== null);
  const way = (a.waypointPath?.waypoints ?? []).map(e7LonLat).filter((c): c is [number, number] => c !== null);
  const middle = raw.length > 0 ? raw : way;
  const geom = lineGeom([...(start ? [start] : []), ...middle, ...(end ? [end] : [])]);
  const top = [...(a.activities ?? [])].sort((x, y) => (y.probability ?? 0) - (x.probability ?? 0))[0];
  return {
    kind: "move",
    startTs: t[0],
    endTs: t[1],
    geom,
    mode: googleMode(a.activityType ?? top?.activityType),
    modeConfidence: top?.probability ?? null,
    distanceM: a.distance ?? a.waypointPath?.distanceMeters ?? null,
    stats: compact({
      confidence: a.confidence,
      edit: a.editConfirmationStatus,
      travelMode: a.waypointPath?.travelMode,
      transit: a.transitPath
        ? compact({
            line: a.transitPath.name,
            color: a.transitPath.hexRgbColor,
            stops: a.transitPath.transitStops?.length,
          })
        : undefined,
      parking: a.parkingEvent?.location ? e7LonLat(a.parkingEvent.location) : undefined,
    }),
  };
}

/** Timed raw-path points of a trip (optional import). */
function rawPathPoints(a: ActivitySegment): IngestPoint[] {
  const out: IngestPoint[] = [];
  for (const p of a.simplifiedRawPath?.points ?? []) {
    const c = e7LonLat(p);
    const ts = parseTime(p.timestamp ?? p.timestampMs);
    if (c && ts !== null) out.push(point({ ts, lon: c[0], lat: c[1], acc: p.accuracyMeters, src: "fused" }));
  }
  return out;
}

const isMonthFile = (relPath: string): boolean => /\d{4}_[A-Z]+\.json$/i.test(relPath);

async function* objects(files: ImportFile[], bytes: ByteCounter, signal: AbortSignal) {
  for (const f of [...files].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    throwIfAborted(signal);
    const doc = await readJson<MonthFile>(f);
    bytes.add(f.size);
    for (const o of doc.timelineObjects ?? []) yield o;
  }
}

export const googleSemantic: Importer = {
  id: "google-semantic",
  label: "Google Semantic Location History (visits & trips)",
  produces: ["segments", "places", "points"],
  sourceType: "import",
  howTo: {
    source: "Google Takeout → Location History (Timeline)",
    files: "The whole “Semantic Location History” folder (one JSON file per month)",
    notes: [
      "Visits become stays and places; trips become moves with their travel mode (walking, train, flying, …).",
      "Each visit or trip lands on the track of the phone that recorded it; ones Google didn't attribute go to a track you choose.",
      "Import Records.json in the same upload so visits and trips line up with the raw points.",
    ],
    verified: true,
  },
  options: [
    {
      key: "places",
      label: "Create places for visited locations",
      type: "boolean",
      default: true,
      help: "One place per Google place ID; re-imports reuse it.",
    },
    {
      key: "attachByTime",
      label: "Attach visits without a device to the track recording at the time",
      type: "boolean",
      default: true,
      help: "Otherwise they all go to the track you choose below.",
    },
    {
      key: "rawPath",
      label: "Also import trip raw-path points",
      type: "boolean",
      default: false,
      help: "Google's simplified path points with timestamps. Usually already in Records.json.",
    },
  ],
  detect(f) {
    if (f.ext !== "json") return 0;
    if (/"timelineObjects"\s*:/.test(f.text)) return isMonthFile(f.relPath) ? 0.95 : 0.85;
    return 0;
  },

  async analyse(files, ctx) {
    const a = new AnalysisBuilder("import");
    const bytes = new ByteCounter(totalSize(files));
    const placeIds = new Set<string>();
    let rows = 0;
    for await (const o of objects(files, bytes, ctx.signal)) {
      if ((++rows & 0x3ff) === 0)
        ctx.progress({ phase: "analysing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
      const v = o.placeVisit;
      const s = v ? visitSegment(v, false) : o.activitySegment ? activitySegment(o.activitySegment) : null;
      if (!s) {
        a.count("skipped");
        continue;
      }
      const key = tagKey(v ? v.location : o.activitySegment?.startLocation);
      a.count("segments");
      if (v?.location?.placeId) placeIds.add(v.location.placeId);
      if (key === null) {
        // Google didn't say which phone recorded it: the user picks a track for all of these.
        a.needsDefaultTrack = true;
        a.count("unattributed");
        continue;
      }
      const src = a.source(key, `Google device ${key.split(":").pop()}`);
      src.segments = (src.segments ?? 0) + 1;
      a.range(src, s.startTs, s.endTs);
      const c = s.geom?.type === "Point" ? (s.geom.coordinates as [number, number]) : null;
      if (c) a.sample(src.key, c[0], c[1]);
    }
    a.count("places", placeIds.size);
    return a.build();
  },

  async run(files, sink, ctx) {
    const withPlaces = ctx.options.places !== false;
    const withRaw = ctx.options.rawPath === true;
    const bytes = new ByteCounter(totalSize(files));
    const batches = new Map<string | null, NormalisedSegment[]>();
    let rows = 0;
    const flush = async (key: string | null) => {
      const b = batches.get(key);
      if (b && b.length > 0) {
        batches.set(key, []);
        await sink.segments(key, b);
      }
    };
    for await (const o of objects(files, bytes, ctx.signal)) {
      if ((++rows & 0xff) === 0)
        ctx.progress({ phase: "importing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
      const v = o.placeVisit;
      const act = o.activitySegment;
      const s = v ? visitSegment(v, withPlaces) : act ? activitySegment(act) : null;
      if (!s) {
        sink.rejected("no_time_or_position", JSON.stringify(v?.duration ?? act?.duration ?? {}).slice(0, 120));
        continue;
      }
      const key = tagKey(v ? v.location : act?.startLocation);
      const batch = batches.get(key) ?? [];
      batches.set(key, batch);
      batch.push(s);
      if (batch.length >= 200) await flush(key);
      if (withRaw && act && key !== null) {
        const pts = rawPathPoints(act);
        if (pts.length > 0) await sink.points(key, pts);
      }
    }
    for (const key of batches.keys()) await flush(key);
  },
};
