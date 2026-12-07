// What the map shows for a time selection: timelines (the personal map's tracks) and map data
// (layers, places, visits & trips) from the enabled maps. Several maps stack like layers; an item on
// two maps is drawn once. Track items stored on maps are not drawn: the personal map's timelines
// decide which tracks are shown (docs/adr/0017-timelines-on-the-personal-map.md).
import {
  dayRange,
  type LinesResponse,
  type Lod,
  type MapDetail,
  type MapItem,
  type SegmentOut,
  type Track,
  TRACK_COLORS,
} from "@outside/shared";
import { useQueries } from "@tanstack/react-query";
import type { FeatureCollection } from "geojson";
import { useMemo } from "react";
import { api, qk } from "../api";
import { modeInfo, segmentMode } from "./activity";
import type { TrackData } from "./MapView";
import type { ColorBy } from "./trackColor";
import { asCollection, segmentFeatures, type Overlay } from "./overlays";

const OVERLAY_COLORS = ["#e8590c", "#7048e8", "#0c8599", "#d6336c", "#2f9e44", "#f08c00"];

/** Spans up to this many days load full-resolution processed points; longer ones load day lines. */
export const POINTS_MAX_DAYS = 3;
/** Visits and trips are shown for spans up to this many days. */
export const SEGMENTS_MAX_DAYS = 31;

export const TIMELINE_KINDS: MapItem["kind"][] = ["track", "segments"];
export const isTimeline = (i: MapItem): boolean => TIMELINE_KINDS.includes(i.kind);

/** An item as shown in the panel: which map it lives on. */
export interface ViewItem extends MapItem {
  mapId: string;
  mapName: string;
}

export const itemKey = (i: { kind: string; refId?: string | null; params?: Record<string, unknown> | null }): string =>
  `${i.kind}:${i.refId ?? ""}:${typeof i.params?.source === "string" ? i.params.source : ""}`;

type PlaceQuery = { tag?: string; tagGroup?: string; place?: string; source?: string; own?: boolean };

/** The GeoJSON query for a map item that holds places (lists, groups, your own, one place). */
export function placeQuery(item: MapItem): PlaceQuery | null {
  if (item.kind === "tag") return { tag: item.refId! };
  if (item.kind === "tag_group") return { tagGroup: item.refId! };
  if (item.kind === "place") return { place: item.refId! };
  if (item.kind === "own_content") {
    const source = typeof item.params?.source === "string" ? item.params.source : undefined;
    return source ? { source } : { own: true };
  }
  return null;
}

export interface TrackLines {
  track: Track;
  data: FeatureCollection;
  style?: MapItem["style"];
  /** Visits & trips (imported and found), for activity colouring. */
  segments?: SegmentOut[];
}

export interface MapContent {
  /** All items of the enabled maps, in map order (for the panel). */
  items: ViewItem[];
  data: TrackData[];
  lines: TrackLines[];
  lod: Lod | null;
  overlays: Overlay[];
  /** Tracks shown (for the timeline, days-with-data and fitting). */
  trackIds: string[];
  /** Google Timeline visits & trips of the shown tracks, in time order (spans up to a month). */
  visits: { track: Track; segment: SegmentOut }[];
  /** Visits & trips are only loaded for spans up to SEGMENTS_MAX_DAYS. */
  visitsAvailable: boolean;
  loading: boolean;
}

export function useMapContent(
  maps: MapDetail[],
  tracks: Track[],
  /** The personal map's timelines that are switched on (none when the personal map is off). */
  timelineTracks: Track[],
  /** Also load and draw the shown tracks' imported visits & trips (Google Timeline). */
  showVisits: boolean,
  /** "activity" also loads every visit & trip (imported and found) of the shown tracks. */
  colorBy: ColorBy,
  sel: { fromDay: string; toDay: string; days: number },
  tz: string,
): MapContent {
  const items = useMemo<ViewItem[]>(
    () =>
      maps.flatMap((m) =>
        m.items.filter((i) => i.kind !== "track").map((i) => ({ ...i, mapId: m.id, mapName: m.name })),
      ),
    [maps],
  );
  // Visible items, each drawn once even if it's on several maps (the first map's style wins).
  const drawn = useMemo(() => {
    const seen = new Set<string>();
    return items.filter((i) => {
      if (!i.visible) return false;
      const k = itemKey(i);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [items]);

  const range = useMemo(
    () => ({ from: dayRange(sel.fromDay, tz).from, to: dayRange(sel.toDay, tz).to }),
    [sel.fromDay, sel.toDay, tz],
  );
  const rangeKey = `${sel.fromDay}_${sel.toDay}`;
  const usePoints = sel.days <= POINTS_MAX_DAYS;

  const shownTracks = timelineTracks.map((track) => ({ track }));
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
            queryKey: ["lines", trackIds.join(","), c.from, c.to, lod, colorBy === "elevation"],
            queryFn: () => api.lines({ tracks: trackIds, from: c.from, to: c.to, lod, alt: colorBy === "elevation" }),
            staleTime: 60_000,
          })),
  });

  const layerItems = drawn.filter((i) => i.kind === "layer");
  const layers = useQueries({
    queries: layerItems.map((i) => ({
      queryKey: qk.layer(i.refId!),
      queryFn: () => api.layerFeatures(i.refId!),
      staleTime: 5 * 60_000,
    })),
  });

  const placeItems = drawn.filter((i) => placeQuery(i) !== null);
  const places = useQueries({
    queries: placeItems.map((i) => {
      const q = placeQuery(i)!;
      return { queryKey: qk.places(q), queryFn: () => api.places(q), staleTime: 60_000 };
    }),
  });

  // Visits & trips of the shown tracks come with the timelines; a map's own visits & trips item for
  // one of those tracks would only draw them twice.
  const visitsAvailable = sel.days <= SEGMENTS_MAX_DAYS;
  const visitTracks = showVisits && visitsAvailable ? timelineTracks : [];
  const visitQueries = useQueries({
    queries: visitTracks.map((t) => ({
      queryKey: qk.segments(t.id, rangeKey),
      queryFn: () => api.segments({ track: t.id, from: range.from, to: range.to }),
    })),
  });
  // Activity colouring: every visit & trip of the shown tracks, imported and found by processing.
  const modeTracks = colorBy === "activity" && visitsAvailable ? timelineTracks : [];
  const modeQueries = useQueries({
    queries: modeTracks.map((t) => ({
      queryKey: ["segments-all", t.id, rangeKey],
      queryFn: () => api.segments({ track: t.id, from: range.from, to: range.to, source: "all" }),
    })),
  });
  const segmentsOf = (id: string) => modeQueries[modeTracks.findIndex((t) => t.id === id)]?.data?.items;

  const segmentItems = visitsAvailable
    ? drawn.filter((i) => i.kind === "segments" && !visitTracks.some((t) => t.id === i.refId))
    : [];
  const segments = useQueries({
    queries: segmentItems.map((i) => ({
      queryKey: qk.segments(i.refId!, rangeKey),
      queryFn: () => api.segments({ track: i.refId!, from: range.from, to: range.to }),
    })),
  });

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

  const overlays: Overlay[] = [];
  const overlayColor = (item: MapItem, i: number) => item.color ?? OVERLAY_COLORS[i % OVERLAY_COLORS.length]!;
  layerItems.forEach((it, i) => {
    const d = layers[i]?.data;
    if (d)
      overlays.push({
        id: it.id,
        kind: "layer",
        color: overlayColor(it, i),
        opacity: it.style?.opacity,
        style: it.style,
        data: asCollection(d),
      });
  });
  placeItems.forEach((it, i) => {
    const d = places[i]?.data;
    if (d)
      overlays.push({
        id: it.id,
        kind: "places",
        color: overlayColor(it, i + 2),
        opacity: it.style?.opacity,
        style: it.style,
        data: asCollection(d),
      });
  });
  segmentItems.forEach((it, i) => {
    const d = segments[i]?.data;
    const track = tracks.find((t) => t.id === it.refId);
    if (d)
      overlays.push({
        id: it.id,
        kind: "segments",
        color: it.style?.color ?? track?.color ?? TRACK_COLORS[0],
        opacity: it.style?.opacity,
        style: it.style,
        data: segmentFeatures(d.items),
      });
  });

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

  const loading = [...points, ...layers, ...places, ...segments, ...visitQueries, ...modeQueries, ...lineChunks].some(
    (q) => q.isLoading,
  );
  return { items, data, lines, lod: usePoints ? null : lod, overlays, trackIds, visits, visitsAvailable, loading };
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
