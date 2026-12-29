import { notifications } from "@mantine/notifications";
import {
  buildStyle,
  DEFAULT_ITEM_STYLE,
  livePointPaint,
  MARKER_ZOOM_SIZES,
  themeInfo,
  type ThemeId,
  trackLinePaint,
  trackPointPaint,
} from "@outside/map-styles";
import type { LivePosition, PointOut, SegmentOut, Track } from "@outside/shared";
import type { CircleLayerSpecification, LineLayerSpecification } from "maplibre-gl";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import Map, {
  Layer,
  type MapLayerMouseEvent,
  type MapRef,
  NavigationControl,
  Popup,
  ScaleControl,
  Source,
} from "react-map-gl/maplibre";
import { boundsOf, featureBounds, liveFeatures, lineFeatures, pointFeatures, type Viewport } from "../lib/geo";
import { CopyIcon, NoteIcon, PinIcon } from "../components/icons";
import { MARKER_PREFIX, NOTE_MARKER, registerMarkerImages } from "./markers";
import { FLAT_MAP } from "./maplibre";
import type { Overlay } from "./overlays";
import { modeInfo, modeLookup } from "./activity";
import { HoverCard, LiveHoverCard, OverlayDetails, OverlayHoverCard, PointPopup } from "./PointPopup";
import {
  activityFeatures,
  type ColorBy,
  gradientColor,
  gradientFeatures,
  lineActivityFeatures,
  lineElevationFeatures,
  lineSpeedFeatures,
  nearestPoint,
  nearestVertex,
  type Snap,
  speedKmh,
} from "./trackColor";
import type { FeatureCollection } from "geojson";
import { useMapConfig } from "./useMapConfig";
import { NEUTRAL_GREY } from "../lib/colors";

export interface TrackData {
  track: Track;
  points: PointOut[];
  /** Visits & trips (imported and found), for activity colouring. */
  segments?: SegmentOut[];
}

interface Props {
  theme: ThemeId;
  data: TrackData[];
  live: LivePosition[];
  timezone: string;
  /** Changes when the user picks a new day/selection: triggers fit-to-data once data arrives. */
  fitKey: string;
  /** The selection's data is still loading: the fit waits until it's all in. */
  loading?: boolean;
  /** Collections and visits/trips, drawn beneath the tracks. */
  overlays?: Overlay[];
  /** Long ranges: each track's day lines (no individual points). */
  lines?: { track: Track; data: FeatureCollection; segments?: SegmentOut[] }[];
  /** Fly to these bounds whenever `key` changes (e.g. a visit picked from the list). */
  focus?: { key: number; bounds: [number, number, number, number] } | null;
  /** Track colouring: each track's own colour, or a gradient by speed or elevation. */
  colorBy?: ColorBy;
  /** Elevation range for the gradient (from the shown points). */
  elevation?: [number, number] | null;
  /**
   * Extra actions in the popup of a collection's place, note, line or area (collections, style, edit,
   * delete). `close` closes the popup.
   */
  itemActions?: (item: { props: Record<string, unknown>; lon: number; lat: number; close: () => void }) => ReactNode;
  /** When set, right-clicking the map offers "Add place here" and "Add note here". */
  onAddHere?: (at: { lat: number; lon: number }, what: "place" | "note") => void;
  /** Open a feature's popup (e.g. a place picked from a sidebar) whenever `key` changes. */
  open?: { key: number; lon: number; lat: number; props: Record<string, unknown> } | null;
  /** What's on screen: once the map loads, then after each pan, zoom, rotation or resize. */
  onViewChange?: (view: Viewport) => void;
}

type LinePaint = NonNullable<LineLayerSpecification["paint"]>;
type CirclePaint = NonNullable<CircleLayerSpecification["paint"]>;

/** A non-track feature under the cursor: an overlay (place, note, line, area, visit, trip) or a live dot. */
type HoverFeature = {
  key: string;
  lon: number;
  lat: number;
  props: Record<string, unknown>;
  live: boolean;
  /** Areas only change the cursor: a card pinned where you entered a big polygon just gets in the way. */
  card: boolean;
  trackName?: string;
};

type Picked =
  | { kind: "point"; snap: Snap }
  | { kind: "overlay"; lon: number; lat: number; props: Record<string, unknown>; trackName?: string };

/** How close (screen pixels) a track's point must be to the cursor for the hover to snap to it. */
const SNAP_PX = 24;

/** Wide, invisible lines over each track, so hovering doesn't need pixel-perfect aim at a thin line. */
const HIT_PAINT: LinePaint = { "line-color": "#000", "line-width": 18, "line-opacity": 0 };

const LINE_TYPES = [
  "match",
  ["geometry-type"],
  ["LineString", "MultiLineString", "Polygon", "MultiPolygon"],
  true,
  false,
];
const POLY_TYPES = ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false];
const POINT_TYPES = ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false];

export function MapView({
  theme,
  data,
  live,
  timezone,
  fitKey,
  loading = false,
  overlays = [],
  lines = [],
  focus,
  colorBy = "track",
  elevation = null,
  itemActions,
  onAddHere,
  open,
  onViewChange,
}: Props) {
  const mapConfig = useMapConfig();
  const mapRef = useRef<MapRef>(null);
  const fittedKey = useRef<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  // Right-click spot, offering "Add place here".
  const [menuAt, setMenuAt] = useState<{ lon: number; lat: number } | null>(null);
  // Overlays mount only once the marker images exist, so symbol layers never ask for a missing image.
  const [markersReady, setMarkersReady] = useState(false);
  const style = useMemo(() => buildStyle(theme, mapConfig), [theme, mapConfig]);
  const palette = themeInfo(theme).palette;
  // Points (short ranges) or day lines (longer ones): a track is in one or the other.
  const trackById = (id: string) =>
    (data.find((d) => d.track.id === id) ?? lines.find((l) => l.track.id === id))?.track;
  const colorOf = (id: string) => trackById(id)?.color ?? NEUTRAL_GREY;
  const [hover, setHover] = useState<Snap | null>(null);
  const [hoverFeature, setHoverFeature] = useState<HoverFeature | null>(null);

  // GeoJSON is rebuilt only when the data changes, not on every hover re-render.
  const liveData = useMemo(() => liveFeatures(live, colorOf), [live, data, lines]); // eslint-disable-line react-hooks/exhaustive-deps
  const modeColor = (m: string) => modeInfo(m).color;
  const trackSources = useMemo(
    () =>
      data.map((d) => {
        const modeAt = d.segments ? modeLookup(d.segments) : null;
        return {
          ...d,
          modeAt,
          pts: pointFeatures(d.track.id, d.points),
          line: lineFeatures(d.points),
          grad:
            colorBy === "track"
              ? null
              : colorBy === "activity"
                ? modeAt && activityFeatures(d.points, modeAt, modeColor)
                : gradientFeatures(d.points, colorBy),
        };
      }),
    [data, colorBy],
  );
  const rangeSources = useMemo(
    () =>
      lines.map((l) => {
        const modeAt = l.segments ? modeLookup(l.segments) : null;
        return {
          ...l,
          modeAt,
          grad:
            colorBy === "speed"
              ? lineSpeedFeatures(l.data)
              : colorBy === "elevation"
                ? lineElevationFeatures(l.data)
                : colorBy === "activity" && modeAt
                  ? lineActivityFeatures(l.data, modeAt, modeColor)
                  : null,
        };
      }),
    [lines, colorBy],
  );
  const gradPaint = (by: ColorBy): LinePaint => ({
    "line-color": (by === "activity"
      ? ["get", "color"]
      : gradientColor(by === "elevation" ? "elevation" : "speed", elevation)) as never,
    "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.5, 12, 2.5, 18, 4],
    "line-opacity": 1,
  });

  // Fit once per (day, selection): to the day's points, or to the overlays when there are none. Only once
  // everything has loaded: before the points arrive the fit would fall back to the overlays (often the
  // whole world) and then stay there, and with several tracks or years it would fit to whichever came first.
  useEffect(() => {
    if (fittedKey.current === fitKey || loading) return;
    const b =
      boundsOf(data.map((d) => d.points)) ??
      featureBounds(lines.map((l) => l.data)) ??
      featureBounds(overlays.map((o) => o.data));
    if (!b || !mapRef.current) return;
    fittedKey.current = fitKey;
    // Nothing sits over the map any more (panels and the timeline bar are beside and below it).
    const wide = mapRef.current.getContainer().clientWidth > 900;
    const padding = wide ? 60 : 40;
    mapRef.current.fitBounds(b, { padding, maxZoom: 16, duration: 600 });
  }, [data, lines, overlays, fitKey, loading]);

  useEffect(() => {
    if (open) setPicked({ kind: "overlay", lon: open.lon, lat: open.lat, props: open.props });
  }, [open]);

  useEffect(() => {
    if (!focus || !mapRef.current) return;
    const wide = mapRef.current.getContainer().clientWidth > 900;
    const padding = wide ? 80 : 60;
    mapRef.current.fitBounds(focus.bounds, { padding, maxZoom: 16, duration: 700 });
  }, [focus]);

  const interactiveIds = [
    "live",
    ...data.map((d) => `hit-${d.track.id}`),
    ...lines.map((l) => `range-hit-${l.track.id}`),
    ...overlays.flatMap((o) => [`ov-pt-${o.id}`, `ov-line-${o.id}`, `ov-fill-${o.id}`]),
  ];

  /** Snap the cursor to the nearest point of the track it's over (or null when it's over none). */
  function snapAt(e: MapLayerMouseEvent): Snap | null {
    const f = e.features?.find((x) => x.layer.id.startsWith("hit-") || x.layer.id.startsWith("range-hit-"));
    if (!f) return null;
    const trackId = f.layer.id.replace(/^(range-)?hit-/, "");
    const { lng, lat } = e.lngLat;
    // Only a point near the cursor: over a long jump between two fixes the nearest one can be far away,
    // and leaping there reads as a glitch.
    const near = (lon: number, lat: number) => {
      const at = e.target.project([lon, lat]);
      return Math.hypot(at.x - e.point.x, at.y - e.point.y) <= SNAP_PX;
    };
    const td = trackSources.find((d) => d.track.id === trackId);
    if (td && td.points.length) {
      const i = nearestPoint(td.points, lng, lat);
      const p = td.points[i]!;
      if (!near(p.lon, p.lat)) return null;
      return {
        trackId,
        lon: p.lon,
        lat: p.lat,
        ts: p.ts,
        point: p,
        speed: speedKmh(td.points, i),
        mode: td.modeAt?.(p.ts),
        alt: p.alt,
      };
    }
    const ld = rangeSources.find((l) => l.track.id === trackId);
    const v = ld ? nearestVertex(ld.data, lng, lat) : null;
    return v && near(v.lon, v.lat)
      ? {
          trackId,
          lon: v.lon,
          lat: v.lat,
          ts: v.ts,
          point: null,
          speed: v.speed,
          mode: ld?.modeAt?.(v.ts),
          alt: v.alt,
        }
      : null;
  }

  /** The screen's corners (a resize ends with `moveend` too, so panels opening and closing count). */
  function reportView(map: {
    getContainer(): HTMLElement;
    unproject(p: [number, number]): { lng: number; lat: number };
  }) {
    if (!onViewChange) return;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const corners: [number, number][] = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ];
    onViewChange(
      corners.map((p) => {
        const { lng, lat } = map.unproject(p);
        return [lng, lat];
      }),
    );
  }

  /** Overlays the visits layer belongs to carry their track's name (`visits-<trackId>`). */
  const overlayTrackName = (layerId: string) => {
    const overlay = overlays.find((o) => layerId.endsWith(o.id));
    return overlay?.id.startsWith("visits-") ? trackById(overlay.id.slice(7))?.name : undefined;
  };

  /** The overlay or live dot under the cursor (tracks are handled by snapAt). */
  function featureAt(e: MapLayerMouseEvent): HoverFeature | null {
    const f = e.features?.find((x) => !x.layer.id.startsWith("hit-") && !x.layer.id.startsWith("range-hit-"));
    if (!f) return null;
    const props = { ...(f.properties ?? {}) };
    const g = f.geometry;
    const isPoint = g.type === "Point";
    // Points anchor on themselves; lines and areas where the cursor entered them (kept while it stays).
    const [lon, lat] = g.type === "Point" ? (g.coordinates as [number, number]) : [e.lngLat.lng, e.lngLat.lat];
    const key = `${f.layer.id}:${isPoint ? `${lon},${lat}` : JSON.stringify(props)}`;
    if (key === hoverFeature?.key) return hoverFeature;
    return {
      key,
      lon,
      lat,
      props,
      live: f.layer.id === "live",
      card: !f.layer.id.startsWith("ov-fill-"),
      trackName: overlayTrackName(f.layer.id),
    };
  }

  /** The topmost thing under the cursor decides: a marker on top of a track is the marker. */
  const overTrack = (e: MapLayerMouseEvent) => {
    const top = e.features?.[0]?.layer.id;
    return top !== undefined && (top.startsWith("hit-") || top.startsWith("range-hit-"));
  };

  function onMouseMove(e: MapLayerMouseEvent) {
    const snap = overTrack(e) ? snapAt(e) : null;
    if (snap?.ts !== hover?.ts || snap?.trackId !== hover?.trackId) setHover(snap);
    const feature = snap ? null : featureAt(e);
    if (feature !== hoverFeature) setHoverFeature(feature);
  }

  function onClick(e: MapLayerMouseEvent) {
    const snap = overTrack(e) ? snapAt(e) : null;
    if (snap) {
      setHover(null);
      return setPicked({ kind: "point", snap });
    }
    const f = e.features?.[0];
    // Live dots have nothing more to show than their hover card.
    if (!f || f.layer.id === "live") return setPicked(null);
    setHoverFeature(null);
    const props = { ...(f.properties ?? {}) };
    const trackName = overlayTrackName(f.layer.id);
    if (f.geometry.type === "Point") {
      const [lon, lat] = f.geometry.coordinates as [number, number];
      setPicked({ kind: "overlay", lon, lat, props, trackName });
    } else setPicked({ kind: "overlay", lon: e.lngLat.lng, lat: e.lngLat.lat, props, trackName });
  }

  return (
    <Map
      ref={mapRef}
      {...FLAT_MAP}
      mapStyle={style}
      initialViewState={{ longitude: 134, latitude: -26, zoom: 3 }}
      style={{ width: "100%", height: "100%" }}
      interactiveLayerIds={interactiveIds}
      onClick={onClick}
      onMouseMove={onMouseMove}
      onMoveEnd={(e) => reportView(e.target)}
      onMouseLeave={() => {
        setHover(null);
        setHoverFeature(null);
      }}
      onContextMenu={(e) => {
        if (!onAddHere) return;
        e.originalEvent.preventDefault();
        setPicked(null);
        setMenuAt({ lon: e.lngLat.lng, lat: e.lngLat.lat });
      }}
      onLoad={(e) => {
        // Marker images: add now, and again whenever a theme change drops them from the style.
        // Marker images are drawn as they're first needed, in each colour asked for.
        registerMarkerImages(e.target);
        setMarkersReady(true);
        reportView(e.target);
        // Dev-only handle for debugging / headless checks (window.__outsideMap).
        if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__outsideMap = e.target;
      }}
      cursor={hover || hoverFeature ? "pointer" : undefined}>
      <NavigationControl position="top-right" />
      <ScaleControl position="bottom-right" />

      <Source id="src-live" type="geojson" data={liveData}>
        <Layer
          id="live"
          type="circle"
          paint={{ ...(livePointPaint("#000", palette) as unknown as CirclePaint), "circle-color": ["get", "color"] }}
        />
      </Source>

      {/* Slots in the layer stack, bottom → top: collections' lines & areas (and trips), tracks, then
          markers and labels, then live dots. Each is an invisible layer the others are inserted before,
          so the order holds whenever a collection or track is switched on. */}
      <Layer id="slot-markers" beforeId="live" type="background" layout={{ visibility: "none" }} />
      <Layer id="slot-tracks" beforeId="slot-markers" type="background" layout={{ visibility: "none" }} />
      <Layer id="slot-lines" beforeId="slot-tracks" type="background" layout={{ visibility: "none" }} />

      {/* Collections and visits & trips: lines and areas beneath the tracks, markers above them. */}
      {(markersReady ? overlays : []).map((o) => {
        const ofCollection = o.kind === "collection";
        // Collections: an item's own style wins, else its collection's. Trips coloured by mode carry `color`.
        const color = ofCollection
          ? ["coalesce", ["get", "styleColor"], o.color]
          : ["coalesce", ["get", "color"], o.color];
        const opacity = ofCollection
          ? ["coalesce", ["get", "styleOpacity"], o.opacity ?? DEFAULT_ITEM_STYLE.opacity]
          : (o.opacity ?? DEFAULT_ITEM_STYLE.opacity);
        const times = (f: number) => (typeof opacity === "number" ? f * opacity : ["*", f, opacity]);
        // Notes are a speech bubble unless they or their collection pick a marker.
        const icon = [
          "coalesce",
          ["get", "styleIcon"],
          o.icon ?? ["match", ["get", "kind"], "note", NOTE_MARKER, "dot"],
        ];
        return (
          <Source key={o.id} id={`src-ov-${o.id}`} type="geojson" data={o.data}>
            <Layer
              id={`ov-fill-${o.id}`}
              beforeId="slot-lines"
              type="fill"
              filter={POLY_TYPES as never}
              paint={{ "fill-color": color as never, "fill-opacity": times(0.15) as never }}
            />
            <Layer
              id={`ov-line-${o.id}`}
              beforeId="slot-lines"
              type="line"
              filter={LINE_TYPES as never}
              layout={{ "line-cap": "round", "line-join": "round" }}
              paint={{
                "line-color": color as never,
                // Trips (visits & trips) are a fine dotted line, so they never read as a recorded track.
                "line-width": (ofCollection
                  ? ["coalesce", ["get", "styleWidth"], o.width ?? DEFAULT_ITEM_STYLE.width]
                  : 2) as never,
                "line-opacity": times(ofCollection ? 0.85 : 0.95) as never,
                ...(ofCollection ? {} : { "line-dasharray": [0, 2] }),
              }}
            />
            {!ofCollection ? (
              <Layer
                id={`ov-pt-${o.id}`}
                beforeId="slot-markers"
                type="circle"
                filter={POINT_TYPES as never}
                paint={{
                  // Stays: a ring with a light centre, larger as you zoom in.
                  "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 14, 7, 18, 10],
                  "circle-color": "#ffffff",
                  "circle-opacity": times(0.85) as never,
                  "circle-stroke-color": color as never,
                  "circle-stroke-width": 2.5,
                }}
              />
            ) : (
              <Layer
                id={`ov-pt-${o.id}`}
                beforeId="slot-markers"
                type="symbol"
                filter={POINT_TYPES as never}
                layout={{
                  // One image per shape and colour, e.g. outside-marker-star-db4436 (markers.ts).
                  // One image per shape, colour and size, painted at the screen's own pixel density so it
                  // shows 1:1 (scaling a bigger image down aliased), e.g. outside-marker-star-db4436-10.
                  // Smaller when zoomed out, where many share the view: each zoom step has its own size.
                  "icon-image": [
                    "step",
                    ["zoom"],
                    ...MARKER_ZOOM_SIZES.flatMap(([z, f], i) => [
                      ...(i === 0 ? [] : [z]),
                      [
                        "concat",
                        MARKER_PREFIX,
                        icon,
                        "-",
                        ["downcase", ["slice", color, 1]],
                        "-",
                        [
                          "to-string",
                          [
                            "round",
                            ["*", 10 * f, ["coalesce", ["get", "styleSize"], o.size ?? DEFAULT_ITEM_STYLE.size]],
                          ],
                        ],
                      ],
                    ]),
                  ] as never,
                  // Pins stand on their point; discs and dots are centred on it.
                  "icon-anchor": ["match", icon, "pin", "bottom", "center"] as never,
                  "icon-allow-overlap": true,
                  "icon-ignore-placement": true,
                }}
                paint={{ "icon-opacity": opacity as never }}
              />
            )}
            <Layer
              id={`ov-label-${o.id}`}
              beforeId="slot-markers"
              type="symbol"
              minzoom={12}
              filter={POINT_TYPES as never}
              layout={{
                "text-field": ["get", "name"],
                "text-font": ["Noto Sans Regular"],
                "text-size": 12,
                "text-offset": [0, 1.1],
                "text-anchor": "top",
                "text-optional": true,
              }}
              paint={{ "text-color": palette.labelText, "text-halo-color": palette.labelHalo, "text-halo-width": 1.5 }}
            />
          </Source>
        );
      })}

      {rangeSources.map(({ track, data: fc, grad }) => (
        <Fragment key={track.id}>
          <Source id={`src-range-${track.id}`} type="geojson" data={fc}>
            {!grad && (
              <Layer
                id={`range-line-${track.id}`}
                beforeId="slot-tracks"
                type="line"
                layout={{ "line-cap": "round", "line-join": "round" }}
                paint={trackLinePaint(track.color) as unknown as LinePaint}
              />
            )}
            <Layer id={`range-hit-${track.id}`} beforeId="slot-tracks" type="line" paint={HIT_PAINT} />
          </Source>
          {grad && (
            <Source id={`src-range-grad-${track.id}`} type="geojson" data={grad}>
              <Layer
                id={`range-grad-${track.id}`}
                beforeId={`range-hit-${track.id}`}
                type="line"
                layout={{ "line-cap": "round", "line-join": "round" }}
                paint={gradPaint(colorBy)}
              />
            </Source>
          )}
        </Fragment>
      ))}

      {/* Tracks (bottom → top): range lines, then per track [points, line]; all in the tracks slot. */}
      {trackSources.map(({ track, pts, line, grad }) => (
        <Fragment key={track.id}>
          <Source id={`src-pts-${track.id}`} type="geojson" data={pts}>
            <Layer
              id={`pts-${track.id}`}
              beforeId="slot-tracks"
              type="circle"
              paint={trackPointPaint(track.color, palette) as unknown as CirclePaint}
            />
          </Source>
          {grad && colorBy !== "track" && (
            <Source id={`src-grad-${track.id}`} type="geojson" data={grad}>
              <Layer
                id={`grad-${track.id}`}
                beforeId="slot-tracks"
                type="line"
                layout={{ "line-cap": "round", "line-join": "round" }}
                paint={gradPaint(colorBy)}
              />
            </Source>
          )}
          <Source id={`src-line-${track.id}`} type="geojson" data={line}>
            {!grad && (
              <Layer
                id={`line-${track.id}`}
                beforeId="slot-tracks"
                type="line"
                layout={{ "line-cap": "round", "line-join": "round" }}
                paint={trackLinePaint(track.color) as unknown as LinePaint}
              />
            )}
            <Layer id={`hit-${track.id}`} beforeId="slot-tracks" type="line" paint={HIT_PAINT} />
          </Source>
        </Fragment>
      ))}

      {/* The hover marker: snapped to the nearest point of the track under the cursor. */}
      {hover && (
        <Source
          id="src-hover"
          type="geojson"
          data={{
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [hover.lon, hover.lat] },
          }}>
          <Layer
            id="hover"
            type="circle"
            paint={{
              "circle-radius": 6,
              "circle-color": "#ffffff",
              "circle-stroke-color": trackById(hover.trackId)?.color ?? NEUTRAL_GREY,
              "circle-stroke-width": 3,
            }}
          />
        </Source>
      )}
      {hover && (!picked || picked.kind !== "point") && (
        <Popup
          longitude={hover.lon}
          latitude={hover.lat}
          closeButton={false}
          closeOnClick={false}
          offset={14}
          className="hover-card"
          maxWidth="260px">
          <HoverCard snap={hover} track={trackById(hover.trackId)} tz={timezone} colorBy={colorBy} />
        </Popup>
      )}

      {hoverFeature?.card &&
        !(picked?.kind === "overlay" && picked.lon === hoverFeature.lon && picked.lat === hoverFeature.lat) && (
          <Popup
            longitude={hoverFeature.lon}
            latitude={hoverFeature.lat}
            closeButton={false}
            closeOnClick={false}
            offset={14}
            className="hover-card"
            maxWidth="260px">
            {hoverFeature.live ? (
              <LiveHoverCard
                track={trackById(String(hoverFeature.props.trackId))}
                ts={Number(hoverFeature.props.ts)}
                tz={timezone}
              />
            ) : (
              <OverlayHoverCard props={hoverFeature.props} tz={timezone} trackName={hoverFeature.trackName} />
            )}
          </Popup>
        )}

      {picked?.kind === "point" && (
        <Popup
          longitude={picked.snap.lon}
          latitude={picked.snap.lat}
          onClose={() => setPicked(null)}
          closeOnClick={false}
          // Don't focus its first button (a focus ring on a chip's ✕ just looks broken).
          focusAfterOpen={false}
          maxWidth="340px">
          <PointPopup snap={picked.snap} track={trackById(picked.snap.trackId)} tz={timezone} />
        </Popup>
      )}
      {picked?.kind === "overlay" && (
        <Popup
          longitude={picked.lon}
          latitude={picked.lat}
          onClose={() => setPicked(null)}
          closeOnClick={false}
          // Don't focus its first button (a focus ring on a chip's ✕ just looks broken).
          focusAfterOpen={false}
          maxWidth="340px">
          <OverlayDetails props={picked.props} tz={timezone} trackName={picked.trackName} />
          {itemActions &&
            ["place", "note", "feature"].includes(String(picked.props.kind)) &&
            typeof picked.props.id === "string" &&
            itemActions({ props: picked.props, lon: picked.lon, lat: picked.lat, close: () => setPicked(null) })}
        </Popup>
      )}
      {menuAt && onAddHere && (
        <Popup
          longitude={menuAt.lon}
          latitude={menuAt.lat}
          onClose={() => setMenuAt(null)}
          closeOnClick
          closeButton={false}
          anchor="top-left"
          offset={4}
          className="map-menu">
          <div role="menu" onKeyDown={(e) => e.key === "Escape" && setMenuAt(null)}>
            <div className="map-menu-label">
              {menuAt.lat.toFixed(5)}, {menuAt.lon.toFixed(5)}
            </div>
            {(
              [
                ["place", "Add a place here", <PinIcon key="i" />],
                ["note", "Add a note here", <NoteIcon key="i" />],
              ] as const
            ).map(([what, label, icon]) => (
              <button
                key={what}
                type="button"
                role="menuitem"
                className="map-menu-item"
                autoFocus={what === "place"}
                onClick={() => {
                  onAddHere({ lat: menuAt.lat, lon: menuAt.lon }, what);
                  setMenuAt(null);
                }}>
                {icon}
                {label}
              </button>
            ))}
            <div className="map-menu-divider" />
            <button
              type="button"
              role="menuitem"
              className="map-menu-item"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(`${menuAt.lat.toFixed(6)}, ${menuAt.lon.toFixed(6)}`)
                  .then(() => notifications.show({ message: "Coordinates copied" }));
                setMenuAt(null);
              }}>
              <CopyIcon />
              Copy coordinates
            </button>
          </div>
        </Popup>
      )}
    </Map>
  );
}
