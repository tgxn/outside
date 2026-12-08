// What the map shows for a time selection (docs/adr/0018-tracks-and-collections.md): the tracks that are
// switched on (with their visits & trips), and the collections that are on. A point in several of the
// collections that are on is drawn once, by the first of them.
import {
  type Collection,
  dayRange,
  type GeoFeatureCollection,
  type LinesResponse,
  type Lod,
  type SegmentOut,
  type Track,
} from "@outside/shared";
import { useQueries } from "@tanstack/react-query";
import type { FeatureCollection } from "geojson";
import { useMemo } from "react";
import { api, qk } from "../api";
import { modeInfo, segmentMode } from "./activity";
import type { TrackData } from "./MapView";
import type { ColorBy } from "./trackColor";
import { asCollection, segmentFeatures, type Overlay } from "./overlays";

/** Collections without a colour of their own take one of these, by position. */
const OVERLAY_COLORS = ["#e8590c", "#7048e8", "#0c8599", "#d6336c", "#2f9e44", "#f08c00"];

/** Spans up to this many days load full-resolution processed points; longer ones load day lines. */
export const POINTS_MAX_DAYS = 3;
/** Visits and trips are shown for spans up to this many days. */
const SEGMENTS_MAX_DAYS = 31;

export interface TrackLines {
  track: Track;
  data: FeatureCollection;
  /** Visits & trips (imported and found), for activity colouring. */
  segments?: SegmentOut[];
}

/** A collection that's on, its colour on the map, and its GeoJSON once loaded. */
export interface ShownCollection {
  collection: Collection;
  color: string;
  data: GeoFeatureCollection | undefined;
}

export interface MapContent {
  data: TrackData[];
  lines: TrackLines[];
  lod: Lod | null;
  overlays: Overlay[];
  /** The collections that are on, with their data (for the side list). */
  collections: ShownCollection[];
  /** Tracks shown (for the timeline, days-with-data and fitting). */
  trackIds: string[];
  /** Google Timeline visits & trips of the shown tracks, in time order (spans up to a month). */
  visits: { track: Track; segment: SegmentOut }[];
  /** Visits & trips are only loaded for spans up to SEGMENTS_MAX_DAYS. */
  visitsAvailable: boolean;
  loading: boolean;
}

export const collectionColor = (m: Collection, i: number): string =>
  m.color ?? OVERLAY_COLORS[i % OVERLAY_COLORS.length]!;

export function useMapContent(
  /** Collections that are on, in panel order. */
  collections: Collection[],
  /** Tracks that are switched on. */
  tracks: Track[],
  /** Also load and draw the shown tracks' imported visits & trips (Google Timeline). */
  showVisits: boolean,
  /** "activity" also loads every visit & trip (imported and found) of the shown tracks. */
  colorBy: ColorBy,
  sel: { fromDay: string; toDay: string; days: number },
  tz: string,
): MapContent {
  const range = useMemo(
    () => ({ from: dayRange(sel.fromDay, tz).from, to: dayRange(sel.toDay, tz).to }),
    [sel.fromDay, sel.toDay, tz],
  );
  const rangeKey = `${sel.fromDay}_${sel.toDay}`;
  const usePoints = sel.days <= POINTS_MAX_DAYS;

  const shownTracks = tracks.map((track) => ({ track }));
  const trackIds = shownTracks.map((x) => x.track.id);

  const points = useQueries({
    queries: (usePoints ? shownTracks : []).map(({ track }) => ({
      queryKey: qk.points(track.id, rangeKey),
      queryFn: () => api.points({ track: track.id, from: range.from, to: range.to }),
    })),
  });

  // Longer spans: day lines, one request per calendar year so big ranges draw progressively.
  const lod: Lod = sel.days <= 7 ? "hi" : sel.days <= 120 ? "mid" : "lo";
  const chunks = useMemo(() => {
    if (usePoints) return [];
    const out: { from: number; to: number }[] = [];
    const firstY = Number(sel.fromDay.slice(0, 4));
    const lastY = Number(sel.toDay.slice(0, 4));
    for (let y = firstY; y <= lastY; y++) {
      const a = y === firstY ? sel.fromDay : `${y}-01-01`;
      const b = y === lastY ? sel.toDay : `${y}-12-31`;
      out.push({ from: dayRange(a, tz).from, to: dayRange(b, tz).to });
    }
    return out;
  }, [usePoints, sel.fromDay, sel.toDay, tz]);
  const lineChunks = useQueries({
    queries:
      trackIds.length === 0
        ? []
        : chunks.map((c) => ({
            queryKey: qk.lines(trackIds, c.from, c.to, lod, colorBy === "elevation"),
            queryFn: () => api.lines({ tracks: trackIds, from: c.from, to: c.to, lod, alt: colorBy === "elevation" }),
            staleTime: 60_000,
          })),
  });

  const geojson = useQueries({
    queries: collections.map((m) => ({
      queryKey: qk.collection(m.id),
      queryFn: () => api.collections.geojson(m.id),
      staleTime: 60_000,
    })),
  });

  // Visits & trips belong to the shown tracks.
  const visitsAvailable = sel.days <= SEGMENTS_MAX_DAYS;
  const visitTracks = showVisits && visitsAvailable ? tracks : [];
  const visitQueries = useQueries({
    queries: visitTracks.map((t) => ({
      queryKey: qk.segments(t.id, rangeKey),
      queryFn: () => api.segments({ track: t.id, from: range.from, to: range.to }),
    })),
  });
  // Activity colouring: every visit & trip of the shown tracks, imported and found by processing.
  const modeTracks = colorBy === "activity" && visitsAvailable ? tracks : [];
  const modeQueries = useQueries({
    queries: modeTracks.map((t) => ({
      queryKey: qk.segments(t.id, rangeKey, "all"),
      queryFn: () => api.segments({ track: t.id, from: range.from, to: range.to, source: "all" }),
    })),
  });
  const segmentsOf = (id: string) => modeQueries[modeTracks.findIndex((t) => t.id === id)]?.data?.items;

  const data: TrackData[] = usePoints
    ? shownTracks.map(({ track }, i) => ({
        track,
        points: points[i]?.data?.points ?? [],
        segments: segmentsOf(track.id),
      }))
    : [];
  const lines: TrackLines[] = usePoints
    ? []
    : shownTracks.map(({ track }) => ({
        track,
        data: linesToFeatures(
          lineChunks.map((q) => q.data),
          track.id,
        ),
        segments: segmentsOf(track.id),
      }));

  const shown: ShownCollection[] = collections.map((collection, i) => ({
    collection,
    color: collectionColor(collection, i),
    data: geojson[i]?.data,
  }));
  const overlays: Overlay[] = [];
  // A place or note in two collections that are both on is drawn once, by the first (its style wins).
  const drawnPoints = new Set<string>();
  for (const { collection, color, data } of shown) {
    if (!data) continue;
    const features = data.features.filter((f) => {
      if (f.properties.kind !== "place" && f.properties.kind !== "note") return true;
      const id = String(f.properties.id);
      if (drawnPoints.has(id)) return false;
      drawnPoints.add(id);
      return true;
    });
    overlays.push({
      id: collection.id,
      kind: "collection",
      color,
      icon: collection.icon,
      size: collection.style?.size,
      opacity: collection.style?.opacity,
      width: collection.style?.width,
      data: asCollection({ ...data, features }),
    });
  }

  const visits: MapContent["visits"] = [];
  visitTracks.forEach((track, i) => {
    const d = visitQueries[i]?.data;
    if (!d) return;
    for (const segment of d.items) visits.push({ track, segment });
    overlays.push({
      id: `visits-${track.id}`,
      kind: "segments",
      color: track.color,
      // With activity colouring, Google's own trips take their mode's colour too.
      data: segmentFeatures(d.items, colorBy === "activity" ? (s) => modeInfo(segmentMode(s)).color : undefined),
    });
  });
  visits.sort((a, b) => a.segment.startTs - b.segment.startTs);

  const loading = [...points, ...geojson, ...visitQueries, ...modeQueries, ...lineChunks].some((q) => q.isLoading);
  return {
    data,
    lines,
    lod: usePoints ? null : lod,
    overlays,
    collections: shown,
    trackIds,
    visits,
    visitsAvailable,
    loading,
  };
}

/** One MultiLineString feature per day; vertices keep their time as a third coordinate. */
function linesToFeatures(responses: (LinesResponse | undefined)[], trackId: string): FeatureCollection {
  const features: FeatureCollection["features"] = [];
  for (const r of responses) {
    for (const d of r?.tracks[trackId]?.days ?? []) {
      features.push({
        type: "Feature",
        properties: { day: d.day },
        geometry: { type: "MultiLineString", coordinates: d.parts },
      });
    }
  }
  return { type: "FeatureCollection", features };
}
