// Google Timeline exported from the phone (2024+): Timeline.json. Android shape
// { semanticSegments, rawSignals, userLocationProfile } and the iOS top-level array.
// docs/08-importers.md#google-on-device-timeline-export-google-timeline-device
import type { IngestPoint, PointSource } from "@outside/shared";
import type { Importer, ImportFile, ImportSink, NormalisedPlace, NormalisedSegment } from "../types";
import { AnalysisBuilder } from "../util/analysis";
import { ByteCounter, probeFile, throwIfAborted, totalSize } from "../util/files";
import { compact, parseLatLng, parseTime, point } from "../util/geo";
import { googleMode, lineGeom, pointGeom, semanticLabel } from "../util/google";
import { jsonArrayItems } from "../util/json";

const KEY = "google:timeline";

type LatLngField = string | { latLng?: string } | undefined;

interface Candidate {
  placeId?: string;
  placeID?: string;
  semanticType?: string;
  probability?: number | string;
  placeLocation?: LatLngField;
  type?: string;
}

interface SemanticSegment {
  startTime?: string;
  endTime?: string;
  visit?: { topCandidate?: Candidate; probability?: number | string };
  activity?: { start?: LatLngField; end?: LatLngField; distanceMeters?: number | string; topCandidate?: Candidate };
  timelinePath?: { point?: string; time?: string; durationMinutesOffsetFromStartTime?: string | number }[];
}

interface RawSignal {
  position?: {
    LatLng?: string;
    accuracyMeters?: number;
    altitudeMeters?: number;
    source?: string;
    timestamp?: string;
    speedMetersPerSecond?: number;
  };
}

const latLng = (f: LatLngField): [number, number] | null => parseLatLng(typeof f === "string" ? f : f?.latLng);
const lonLat = (f: LatLngField): [number, number] | null => {
  const c = latLng(f);
  return c ? [c[1], c[0]] : null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

function place(c: Candidate | undefined): NormalisedPlace | null {
  const ll = latLng(c?.placeLocation);
  if (!c || !ll) return null;
  return {
    name: semanticLabel(c.semanticType) ?? "Visited place",
    lat: ll[0],
    lon: ll[1],
    source: "google-visit",
    externalIds: compact({ googlePlaceId: c.placeId ?? c.placeID, googleSemanticType: c.semanticType }) as Record<
      string,
      string
    >,
    // Google's whole candidate record (probability, semantic type…).
    details: { ...c },
  };
}

export function segmentOf(s: SemanticSegment, withPlaces: boolean): NormalisedSegment | null {
  const start = parseTime(s.startTime);
  const end = parseTime(s.endTime);
  if (start === null || end === null) return null;
  if (s.visit) {
    const ll = latLng(s.visit.topCandidate?.placeLocation);
    if (!ll) return null;
    return {
      kind: "stay",
      startTs: start,
      endTs: end,
      geom: pointGeom([ll[1], ll[0]]),
      place: withPlaces ? place(s.visit.topCandidate) : null,
      modeConfidence: num(s.visit.probability),
    };
  }
  if (s.activity) {
    const a = s.activity;
    const coords = [lonLat(a.start), lonLat(a.end)].filter((c): c is [number, number] => c !== null);
    return {
      kind: "move",
      startTs: start,
      endTs: end,
      geom: lineGeom(coords),
      mode: googleMode(a.topCandidate?.type),
      modeConfidence: num(a.topCandidate?.probability),
      distanceM: num(a.distanceMeters),
    };
  }
  return null;
}

/** Points along a timelinePath (Android has times; iOS has minute offsets from the segment start). */
export function pathPoints(s: SemanticSegment): IngestPoint[] {
  const start = parseTime(s.startTime);
  const out: IngestPoint[] = [];
  for (const p of s.timelinePath ?? []) {
    const ll = parseLatLng(p.point);
    const offset = num(p.durationMinutesOffsetFromStartTime);
    const ts = parseTime(p.time) ?? (start !== null && offset !== null ? start + offset * 60_000 : null);
    if (ll && ts !== null) out.push(point({ ts, lat: ll[0], lon: ll[1], src: "fused" }));
  }
  return out;
}

const SOURCES: Record<string, PointSource> = { gps: "gps", wifi: "wifi", cell: "cell", unknown: "unknown" };

export function signalPoint(r: RawSignal): IngestPoint | null {
  const p = r.position;
  const ll = parseLatLng(p?.LatLng);
  const ts = parseTime(p?.timestamp);
  if (!p || !ll || ts === null) return null;
  const raw = p.source?.toLowerCase();
  return point({
    ts,
    lat: ll[0],
    lon: ll[1],
    acc: p.accuracyMeters,
    alt: p.altitudeMeters,
    spd: p.speedMetersPerSecond,
    src: raw ? (SOURCES[raw] ?? "unknown") : undefined,
  });
}

const isIos = (text: string): boolean => /^\s*\[/.test(text);

/** Every semantic segment, from either shape. */
async function* segments(f: ImportFile, ios: boolean, onBytes: (n: number) => void) {
  yield* jsonArrayItems<SemanticSegment>(f, ios ? null : "semanticSegments", onBytes);
}

async function readKind(f: ImportFile): Promise<boolean> {
  return isIos((await probeFile(f)).text);
}

async function sendPoints(sink: ImportSink, buf: IngestPoint[], force = false): Promise<void> {
  if (buf.length >= 5000 || (force && buf.length > 0)) await sink.points(KEY, buf.splice(0));
}

export const googleTimelineDevice: Importer = {
  id: "google-timeline-device",
  label: "Google Timeline from your phone (Timeline.json)",
  produces: ["points", "segments", "places"],
  sourceType: "phone",
  preset: "google-import",
  howTo: {
    source:
      "On the phone: Settings → Location → Location services → Timeline → Export Timeline data (Android); Google Maps → Your Timeline → Export (iPhone)",
    files: "Timeline.json (or location-history.json on iPhone)",
    notes: [
      "Google moved Timeline onto phones in 2024; this is the only way to get history recorded since then.",
      "The export has no device names: everything goes into one track.",
    ],
    verified: false,
  },
  options: [
    { key: "places", label: "Create places for visited locations", type: "boolean", default: true },
    {
      key: "rawSignals",
      label: "Import raw position signals",
      type: "boolean",
      default: true,
      help: "Individual fixes with accuracy, in addition to the timeline path.",
    },
  ],
  detect(f) {
    if (f.ext !== "json") return 0;
    if (/"semanticSegments"\s*:/.test(f.text)) return 0.95;
    if (
      isIos(f.text) &&
      /"startTime"/.test(f.text) &&
      /"(visit|activity|timelinePath)"/.test(f.text) &&
      /geo:/.test(f.text)
    )
      return 0.9;
    return 0;
  },

  async analyse(files, ctx) {
    const a = new AnalysisBuilder("phone");
    a.source(KEY, "Google Timeline (phone)");
    const bytes = new ByteCounter(totalSize(files));
    let rows = 0;
    const tick = () => {
      if ((++rows & 0x3fff) === 0) {
        throwIfAborted(ctx.signal);
        ctx.progress({ phase: "analysing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
      }
    };
    for (const f of files) {
      const ios = await readKind(f);
      for await (const s of segments(f, ios, bytes.add)) {
        tick();
        const seg = segmentOf(s, false);
        if (seg) {
          const src = a.source(KEY, "Google Timeline (phone)");
          src.segments = (src.segments ?? 0) + 1;
          a.range(src, seg.startTs, seg.endTs);
          a.count("segments");
        }
        for (const p of pathPoints(s)) a.point(KEY, "Google Timeline (phone)", p.ts, p.lon, p.lat);
      }
      if (!ios) {
        for await (const r of jsonArrayItems<RawSignal>(f, "rawSignals")) {
          tick();
          const p = signalPoint(r);
          if (p) a.point(KEY, "Google Timeline (phone)", p.ts, p.lon, p.lat);
        }
      }
    }
    return a.build();
  },

  async run(files, sink, ctx) {
    const withPlaces = ctx.options.places !== false;
    const withSignals = ctx.options.rawSignals !== false;
    const bytes = new ByteCounter(totalSize(files));
    let rows = 0;
    const tick = () => {
      if ((++rows & 0x3fff) === 0) {
        throwIfAborted(ctx.signal);
        ctx.progress({ phase: "importing", bytesDone: bytes.done, bytesTotal: bytes.total, rows });
      }
    };
    for (const f of files) {
      const ios = await readKind(f);
      const segs: NormalisedSegment[] = [];
      const pts: IngestPoint[] = [];
      for await (const s of segments(f, ios, bytes.add)) {
        tick();
        const seg = segmentOf(s, withPlaces);
        if (seg) segs.push(seg);
        else if (!s.timelinePath) sink.rejected("unreadable_segment", s.startTime);
        if (segs.length >= 200) await sink.segments(KEY, segs.splice(0));
        pts.push(...pathPoints(s));
        await sendPoints(sink, pts);
      }
      if (segs.length > 0) await sink.segments(KEY, segs);
      if (withSignals && !ios) {
        for await (const r of jsonArrayItems<RawSignal>(f, "rawSignals")) {
          tick();
          const p = signalPoint(r);
          if (p) pts.push(p);
          await sendPoints(sink, pts);
        }
      }
      await sendPoints(sink, pts, true);
      if (!ios && withPlaces) {
        const places: NormalisedPlace[] = [];
        for await (const fp of jsonArrayItems<{ placeId?: string; placeLocation?: string; label?: string }>(
          f,
          "userLocationProfile.frequentPlaces",
        )) {
          const ll = parseLatLng(fp.placeLocation);
          if (!ll) continue;
          places.push({
            name: semanticLabel(fp.label) ?? "Frequent place",
            lat: ll[0],
            lon: ll[1],
            source: "google-labeled",
            externalIds: compact({ googlePlaceId: fp.placeId }) as Record<string, string>,
            // The same collection Google's own labelled places (Maps → "Labeled places") go into.
            collections: [{ folder: "Google Maps", collection: "Labeled places" }],
            details: { ...fp },
          });
        }
        await sink.places(places);
      }
    }
  },
};
