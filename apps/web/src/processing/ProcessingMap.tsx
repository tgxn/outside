// The editor's map: raw points coloured by what the preview did with them, the preview line,
// the active version's line (dashed) for comparison, and stay circles.
import { buildStyle, type ThemeId } from "@outside/map-styles";
import type { ProcessedPoint, Segment } from "@outside/pipeline";
import type { PointsResponse, RawPointOut } from "@outside/shared";
import type { Feature, FeatureCollection, LineString, Point, Polygon } from "geojson";
import { setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useMemo, useRef } from "react";
import Map, {
  Layer,
  type MapLayerMouseEvent,
  type MapRef,
  NavigationControl,
  ScaleControl,
  Source,
} from "react-map-gl/maplibre";
import { useMapConfig } from "../map/useMapConfig";
import { KIND_INFO, type PointKind } from "./flags";
import { FLAT_MAP } from "../map/flat";

setWorkerUrl(maplibreWorkerUrl);

const GAP_MS = 15 * 60_000;

interface Props {
  theme: ThemeId;
  color: string;
  raw: RawPointOut[];
  kinds: Map<number, PointKind>;
  preview: ProcessedPoint[];
  stays: Segment[];
  active: PointsResponse["points"];
  highlightTs: number | null;
  fitKey: string;
  onPick: (ts: number) => void;
}

function lines(pts: { ts: number; lat: number; lon: number }[]): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = [];
  let cur: [number, number][] = [];
  let last = -Infinity;
  const flush = () => {
    if (cur.length > 1)
      features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: cur } });
    cur = [];
  };
  for (const p of pts) {
    if (p.ts - last > GAP_MS) flush();
    cur.push([p.lon, p.lat]);
    last = p.ts;
  }
  flush();
  return { type: "FeatureCollection", features };
}

function circle(lon: number, lat: number, radiusM: number): Polygon {
  const ring: [number, number][] = [];
  const kLat = radiusM / 111_195;
  const kLon = kLat / Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * 2 * Math.PI;
    ring.push([lon + Math.cos(a) * kLon, lat + Math.sin(a) * kLat]);
  }
  return { type: "Polygon", coordinates: [ring] };
}

export function ProcessingMap({
  theme,
  color,
  raw,
  kinds,
  preview,
  stays,
  active,
  highlightTs,
  fitKey,
  onPick,
}: Props) {
  const mapConfig = useMapConfig();
  const style = useMemo(() => buildStyle(theme, mapConfig), [theme, mapConfig]);
  const map = useRef<MapRef>(null);

  const rawFc = useMemo<FeatureCollection<Point>>(
    () => ({
      type: "FeatureCollection",
      features: raw.map((p) => {
        const kind = kinds.get(p.ts) ?? "kept";
        return {
          type: "Feature",
          properties: {
            ts: p.ts,
            color: KIND_INFO[kind].color,
            dropped: kind !== "kept" && kind !== "stationary" && kind !== "gap_jump",
          },
          geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        };
      }),
    }),
    [raw, kinds],
  );
  const previewFc = useMemo(() => lines(preview), [preview]);
  const activeFc = useMemo(() => lines(active), [active]);
  const stayFc = useMemo<FeatureCollection<Polygon>>(
    () => ({
      type: "FeatureCollection",
      features: stays
        .filter((s) => s.lat !== null && s.lon !== null)
        .map((s) => ({
          type: "Feature",
          properties: {},
          geometry: circle(s.lon!, s.lat!, Math.max(s.radiusM ?? 0, 15)),
        })),
    }),
    [stays],
  );
  const hi = highlightTs === null ? null : raw.find((p) => p.ts === highlightTs);
  const hiFc = useMemo<FeatureCollection<Point>>(
    () => ({
      type: "FeatureCollection",
      features: hi
        ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [hi.lon, hi.lat] } }]
        : [],
    }),
    [hi],
  );

  // Fit to the raw points whenever a new range loads.
  useEffect(() => {
    const m = map.current;
    if (!m || raw.length === 0) return;
    let w = 180,
      s = 90,
      e = -180,
      n = -90;
    for (const p of raw) {
      w = Math.min(w, p.lon);
      e = Math.max(e, p.lon);
      s = Math.min(s, p.lat);
      n = Math.max(n, p.lat);
    }
    m.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: 40, maxZoom: 17, duration: 0 },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, raw.length > 0]);

  const onClick = (e: MapLayerMouseEvent) => {
    const ts = e.features?.[0]?.properties?.ts;
    if (typeof ts === "number") onPick(ts);
  };

  return (
    <Map
      ref={map}
      {...FLAT_MAP}
      initialViewState={{ longitude: 0, latitude: 20, zoom: 1 }}
      mapStyle={style}
      style={{ width: "100%", height: "100%" }}
      interactiveLayerIds={["raw-points"]}
      onClick={onClick}
      cursor="crosshair"
      attributionControl={{ compact: true }}>
      <NavigationControl position="top-right" showCompass={false} />
      <ScaleControl position="bottom-left" />
      <Source id="stays" type="geojson" data={stayFc}>
        <Layer id="stay-fill" type="fill" paint={{ "fill-color": color, "fill-opacity": 0.12 }} />
        <Layer id="stay-outline" type="line" paint={{ "line-color": color, "line-width": 1, "line-opacity": 0.6 }} />
      </Source>
      <Source id="active-line" type="geojson" data={activeFc}>
        <Layer
          id="active-line"
          type="line"
          layout={{ "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": "#495057", "line-width": 2, "line-dasharray": [2, 2], "line-opacity": 0.7 }}
        />
      </Source>
      <Source id="preview-line" type="geojson" data={previewFc}>
        <Layer
          id="preview-line"
          type="line"
          layout={{ "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": color, "line-width": 3, "line-opacity": 0.9 }}
        />
      </Source>
      <Source id="raw-points" type="geojson" data={rawFc}>
        <Layer
          id="raw-points"
          type="circle"
          paint={{
            "circle-radius": ["case", ["get", "dropped"], 4.5, 2.5],
            "circle-color": ["get", "color"],
            "circle-stroke-color": "#fff",
            "circle-stroke-width": ["case", ["get", "dropped"], 1, 0],
          }}
        />
      </Source>
      <Source id="highlight" type="geojson" data={hiFc}>
        <Layer
          id="highlight"
          type="circle"
          paint={{
            "circle-radius": 8,
            "circle-color": "rgba(0,0,0,0)",
            "circle-stroke-color": "#000",
            "circle-stroke-width": 2,
          }}
        />
      </Source>
    </Map>
  );
}
