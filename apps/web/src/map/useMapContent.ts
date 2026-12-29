// What the map shows for a time selection (docs/adr/0018-tracks-and-collections.md): the tracks that are
// switched on, and the collections that are on. A point in several of the collections that are on is
// drawn once, by the first of them.
import {
  type Collection,
  dayNum,
  type GeoFeatureCollection,
  type LinesResponse,
  POINTS_MAX_DAYS,
  selectionRange,
  type Track,
  yearChunks,
} from "@outside/shared";
import { collectionColor } from "@outside/map-styles";
import { useQueries } from "@tanstack/react-query";
import type { FeatureCollection } from "geojson";
import { useMemo } from "react";
import { api, qk } from "../api";
import type { TrackData } from "./MapView";
import type { ColorBy } from "./trackColor";
import { asCollection, type Overlay } from "./overlays";

export interface TrackLines {
  track: Track;
  data: FeatureCollection;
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
  /** True when the tracks are drawn from day lines (spans over POINTS_MAX_DAYS) rather than points. */
  dayLines: boolean;
  overlays: Overlay[];
  /** The collections that are on, with their data (for the side list). */
  collections: ShownCollection[];
  /** Tracks shown (for the timeline, days-with-data and fitting). */
  trackIds: string[];
  loading: boolean;
}

export function useMapContent(
  /** Collections that are on, in panel order. */
  collections: Collection[],
  /** Tracks that are switched on. */
  tracks: Track[],
  colorBy: ColorBy,
  sel: { fromDay: string; toDay: string; days: number },
  tz: string,
): MapContent {
  const range = useMemo(
    () => selectionRange({ from: dayNum(sel.fromDay), to: dayNum(sel.toDay) }, tz),
    [sel.fromDay, sel.toDay, tz],
  );
  const rangeKey = `${sel.fromDay}_${sel.toDay}`;
  const usePoints = sel.days <= POINTS_MAX_DAYS;
  const trackIds = tracks.map((t) => t.id);

  const points = useQueries({
    queries: (usePoints ? tracks : []).map((track) => ({
      queryKey: qk.points(track.id, rangeKey),
      queryFn: () => api.points({ track: track.id, from: range.from, to: range.to }),
    })),
  });

  // Longer spans: day lines at full detail, one request per calendar year so big ranges draw progressively.
  const chunks = useMemo(
    () => (usePoints ? [] : yearChunks({ from: dayNum(sel.fromDay), to: dayNum(sel.toDay) }, tz)),
    [usePoints, sel.fromDay, sel.toDay, tz],
  );
  const alt = colorBy === "elevation";
  const lineChunks = useQueries({
    queries:
      trackIds.length === 0
        ? []
        : chunks.map((c) => ({
            queryKey: qk.lines(trackIds, c.from, c.to, alt),
            queryFn: () => api.lines({ tracks: trackIds, from: c.from, to: c.to, alt }),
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

  const data: TrackData[] = usePoints
    ? tracks.map((track, i) => ({ track, points: points[i]?.data?.points ?? [] }))
    : [];
  const lines: TrackLines[] = usePoints
    ? []
    : tracks.map((track) => ({
        track,
        data: linesToFeatures(
          lineChunks.map((q) => q.data),
          track.id,
        ),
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
      color,
      icon: collection.icon,
      size: collection.style?.size,
      opacity: collection.style?.opacity,
      width: collection.style?.width,
      data: asCollection({ ...data, features }),
    });
  }

  const loading = [...points, ...geojson, ...lineChunks].some((q) => q.isLoading);
  return { data, lines, dayLines: !usePoints, overlays, collections: shown, trackIds, loading };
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
