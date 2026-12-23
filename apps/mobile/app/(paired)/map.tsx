// The map, the app's home screen: the tracks of the days picked in the day sheet (a day, week, month, year or
// any range) from the server (every track you can read: your devices, imports and tracks shared with you,
// each in its colour; up to POINTS_MAX_DAYS days from their points, longer spans from the server's day lines,
// as on the web) + this phone's fixes the server hasn't drawn yet (uploaded ones in this track's colour, unsent
// ones faded to UNSENT_OPACITY; src/lib/trackLines.ts), and the places and notes of the collections that are on, with
// the web's markers (My places and lists of favourites until you pick others; src/lib/mapMarkers.ts).
// Long-press to add a note or place. Themes and markers come from @outside/map-styles (same as the web).
// The location dot, drawn above everything, is the tracker's latest fix with an arrow for the direction of
// travel (src/locationPuck.tsx; the tracker is the app's only location source). The top corners open the
// Settings (left) and Notes & Places (right) panels, with the credits and compass beneath them
// (src/mapControls.tsx). The day sheet sits at the bottom with the buttons above it; it holds the legend and the
// live speed, heading and altitude (src/liveStats.tsx), and drags up into presets, a calendar heatmap and a
// histogram (src/daySheet.tsx). Two fingers rotate the map but don't tilt it. The map runs under the status bar, so while
// it shows, the bar's icons follow the map theme (dark icons on a light map) rather than the phone's mode.
import {
  Camera,
  type CameraRef,
  GeoJSONSource,
  Images,
  Layer,
  Map as MapView,
  type MapRef,
} from "@maplibre/maplibre-react-native";
import {
  buildStyle,
  DEFAULT_MAP_CONFIG,
  MARKER_ZOOM_SIZES,
  type MapConfig,
  themeInfo,
  trackLineCasingPaint,
  trackLinePaint,
} from "@outside/map-styles";
import {
  clampToToday,
  dayKey,
  dayKeyOf,
  dayNum,
  type DayRangeSel,
  type PointOut,
  POINTS_MAX_DAYS,
  rangeAround,
  rangeUnit,
  selectionDays,
  selectionRange,
  spanLod,
  yearChunks,
} from "@outside/shared";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useFocusEffect, useIsFocused } from "expo-router";
import { StatusBar } from "expo-status-bar";
import type { Feature, FeatureCollection, LineString } from "geojson";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Button, Checkbox, Dialog, FAB, List, Portal, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type StoredFix, Tracker } from "../../modules/outside-tracker";
import { listCollections, listNotes, listPlaces, useDataVersion } from "../../src/content";
import { DaySheet } from "../../src/daySheet";
import { getMeta, setMeta } from "../../src/db";
import { useAppActive } from "../../src/hooks";
import { LiveStats } from "../../src/liveStats";
import { type MapItem, markerFeatures, shownCollections, shownColor } from "../../src/lib/mapMarkers";
import { continueLine, lastOf, lineFeatures, linesParts, splitLine } from "../../src/lib/trackLines";
import { usePhoneLocation } from "../../src/location";
import { LocationPuck } from "../../src/locationPuck";
import { BearingFeed, CONTROLS_HEIGHT, MapControls } from "../../src/mapControls";
import { useMarkerImages } from "../../src/markerImages";
import { useMapTheme } from "../../src/mapTheme";
import { usePaired } from "../../src/session";
import { formatCount } from "../../src/format";

const MIN_FIT_DEG = 0.005;
/** Unsent fixes continue this phone's line in its own colour, faded so the not-yet-synced part stands apart. */
const UNSENT_OPACITY = 0.4;

/** Before this phone's fixes for the days shown have loaded. */
const NO_FIXES: StoredFix[] = [];

const collection = (features: Feature<LineString>[]): FeatureCollection<LineString> => ({
  type: "FeatureCollection",
  features,
});

/** The collections picked for the map (null: the defaults), kept in the meta table. */
const PICKED_KEY = "map_collections";
function readPicked(): string[] | null {
  try {
    const v = JSON.parse(getMeta(PICKED_KEY) ?? "null") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

/** Markers are smaller zoomed out, where many share the view (the web's sizes). */
const MARKER_SIZE_BY_ZOOM = ["step", ["zoom"], ...MARKER_ZOOM_SIZES.flatMap(([z, f], i) => (i === 0 ? [f] : [z, f]))];

export default function MapScreen() {
  const { api, creds } = usePaired();
  const camera = useRef<CameraRef>(null);
  const map = useRef<MapRef>(null);
  // The camera's centre, for the compass to turn the map north about it, and its bearing for the compass.
  const center = useRef<[number, number]>([134, -26]);
  const bearing = useMemo(() => new BearingFeed(), []);
  const fittedSel = useRef<string | null>(null);
  // The closed day sheet's height, so the fit keeps the tracks shown clear of it.
  const panelHeight = useRef(0);
  // The map runs under the status bar, so the top controls are placed below it.
  const insets = useSafeAreaInsets();
  const controlsTop = Math.round(insets.top) + 8;
  // Camera commands sent before the native map has loaded are dropped, so the fit waits for it.
  const [mapReady, setMapReady] = useState(false);
  // Follows the system colour scheme; each scheme's theme is picked in Settings → Map.
  const theme = useMapTheme();
  // Mounted only while focused: the latest-mounted StatusBar wins, and the root's takes over again on blur.
  const focused = useIsFocused();
  const [pending, setPending] = useState<{ lon: number; lat: number } | null>(null);
  // This phone's fixes for the days shown, with the range they were loaded for.
  const [local, setLocal] = useState<{ key: string; fixes: StoredFix[] }>({ key: "", fixes: NO_FIXES });
  const version = useDataVersion();
  const phone = usePhoneLocation();
  const active = useAppActive();

  const me = useQuery({ queryKey: ["me"], queryFn: () => api.auth.me() });
  const tz = me.data?.user.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = dayNum(dayKey(Date.now(), tz));
  // The days shown, both ends included (day numbers; @outside/shared ranges).
  const [sel, setSel] = useState<DayRangeSel>(() => {
    const n = dayNum(dayKey(Date.now(), tz));
    return { from: n, to: n };
  });
  const select = (s: DayRangeSel) => setSel(clampToToday(s, today));
  const selKey = `${dayKeyOf(sel.from)}_${dayKeyOf(sel.to)}`;
  const range = useMemo(() => selectionRange(sel, tz), [sel, tz]);
  const spanDays = selectionDays(sel);
  // A few days come as points; longer spans as day lines, as on the web.
  const usePoints = spanDays <= POINTS_MAX_DAYS;

  const mapConfig = useQuery({
    queryKey: ["map-config"],
    queryFn: () => api.mapConfig<MapConfig>(),
    staleTime: Infinity,
  });
  const queryClient = useQueryClient();
  // Every track you can read: this phone's, your other devices and imports, and tracks people share with you.
  const tracks = useQuery({ queryKey: ["tracks"], queryFn: () => api.tracks.list() });
  const allTracks = useMemo(() => tracks.data?.items ?? [], [tracks.data]);
  const allIds = useMemo(() => allTracks.map((t) => t.id), [allTracks]);

  // Which tracks have data on the days shown, so the phone only asks for those, and how many points. Never
  // limit=1: that asks /days for just the nearest day with data, without the per-track counts.
  const days = useQuery({
    queryKey: ["days", allIds, selKey],
    queryFn: () =>
      api.days({
        tracks: allIds,
        from: range.from,
        to: range.to,
        byTrack: true,
        limit: Math.min(20_000, Math.max(400, spanDays + 2)),
      }),
    enabled: allIds.length > 0,
  });
  // This phone's track is always asked for: today's day summary may lag behind uploads.
  const dayTrackIds = useMemo(() => {
    const ids = new Set<string>([creds.trackId]);
    for (const d of days.data?.items ?? []) for (const id of Object.keys(d.byTrack ?? {})) ids.add(id);
    return [...ids];
  }, [days.data, creds.trackId]);

  const server = useQueries({
    queries: (usePoints ? dayTrackIds : []).map((id) => ({
      queryKey: ["points", id, selKey],
      queryFn: () => api.points({ track: id, from: range.from, to: range.to }),
    })),
  });
  // Longer spans: every track's day lines, a calendar year per request.
  const lod = spanLod(spanDays);
  const chunks = useMemo(() => (usePoints ? [] : yearChunks(sel, tz)), [usePoints, sel, tz]);
  const lineChunks = useQueries({
    queries:
      allIds.length === 0
        ? []
        : chunks.map((c) => ({
            queryKey: ["lines", allIds, c.from, c.to, lod],
            queryFn: () => api.lines({ tracks: allIds, from: c.from, to: c.to, lod }),
            staleTime: 60_000,
          })),
  });
  const linesLoading = lineChunks.some((q) => q.isLoading);

  const style = useMemo(() => buildStyle(theme, mapConfig.data ?? DEFAULT_MAP_CONFIG), [theme, mapConfig.data]);
  // JSON string: MapLibre RN bundles its own copy of the style-spec types.
  const styleJson = useMemo(() => JSON.stringify(style), [style]);
  const palette = themeInfo(theme).palette;

  // Each track's line as parts, in each track's colour.
  const colorOf = useMemo(() => new Map(allTracks.map((t) => [t.id, t.color])), [allTracks]);
  const lineResponses = lineChunks.map((q) => q.data);
  const lineTrackIds = new Set<string>([creds.trackId]);
  for (const r of lineResponses) for (const id of Object.keys(r?.tracks ?? {})) lineTrackIds.add(id);
  const serverByTrack = (usePoints ? dayTrackIds : [...lineTrackIds]).map((id, i) => ({
    id,
    color: colorOf.get(id) ?? palette.accent,
    parts: usePoints ? splitLine((server[i]?.data?.points ?? []) as PointOut[]) : linesParts(lineResponses, id),
  }));
  const loading = tracks.isLoading || days.isLoading || server.some((q) => q.isLoading) || linesLoading;
  const ownServer = serverByTrack.find((t) => t.id === creds.trackId)?.parts ?? [];
  const lastServerTs = lastOf(ownServer)?.ts ?? -Infinity;

  // This phone's fixes: all of a few days', for the fit and the unsent count; over day lines, only those after
  // the line's end (a long span would hold more than the tracker hands over at once), once it's known.
  const localFrom = usePoints ? range.from : linesLoading ? null : Math.max(range.from, lastServerTs + 1);
  const localKey = localFrom === null ? null : `${localFrom}_${range.to}`;
  const localKeyRef = useRef(localKey);
  localKeyRef.current = localKey;
  const localReady = local.key === localKey;
  const localFixes = localReady ? local.fixes : NO_FIXES;
  const loadLocal = useCallback(async () => {
    if (localFrom === null) return;
    const key = `${localFrom}_${range.to}`;
    const fixes = await Tracker.getFixes(localFrom, range.to, 20_000).catch(() => NO_FIXES);
    // A newer selection may have asked since.
    if (key === localKeyRef.current) setLocal({ key, fixes });
  }, [localFrom, range.to]);

  useFocusEffect(
    useCallback(() => {
      void queryClient.invalidateQueries({ queryKey: ["points"] });
      void queryClient.invalidateQueries({ queryKey: ["lines"] });
      void queryClient.invalidateQueries({ queryKey: ["days"] });
    }, [queryClient]),
  );
  // This phone's fixes, followed while the tab shows and the app is in the foreground; caught up on return.
  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      void loadLocal();
      const subs = [
        Tracker.addListener("onFix", () => void loadLocal()),
        // An upload moves fixes from unsent to the server line.
        Tracker.addListener("onUpload", () => {
          void loadLocal();
          void queryClient.invalidateQueries({ queryKey: ["points", creds.trackId] });
        }),
      ];
      return () => subs.forEach((s) => s.remove());
    }, [active, loadLocal, queryClient, creds.trackId]),
  );

  // This phone's line: the server's (processed) points or day line, then fixes this phone has uploaded since
  // its end, drawn as uploaded straight away (the server only has them once it has processed them, and the map
  // only once it asks again), then the unsent ones, faded.
  const uploadedNew = localFixes.filter((f) => f.uploaded && f.ts > lastServerTs);
  const ownParts = continueLine(ownServer, uploadedNew);
  const serverCount =
    (usePoints
      ? serverByTrack.reduce((n, t) => n + t.parts.reduce((m, p) => m + p.length, 0), 0)
      : (days.data?.items ?? [])
          // A day summary can reach into the day either side of the selection.
          .filter((d) => d.day >= dayKeyOf(sel.from) && d.day <= dayKeyOf(sel.to))
          .reduce((n, d) => n + d.count, 0)) + uploadedNew.length;
  const serverLines = collection(
    serverByTrack.flatMap((t) => lineFeatures(t.id === creds.trackId ? ownParts : t.parts, t.color)),
  );
  const unsent = localFixes.filter((f) => !f.uploaded);
  const lastOwn = lastOf(ownParts);
  const unsentNew = unsent.filter((f) => f.ts > (lastOwn?.ts ?? -Infinity));
  const ownColor = colorOf.get(creds.trackId) ?? palette.accent;
  const unsentLines = collection(lineFeatures(splitLine(lastOwn ? [lastOwn, ...unsentNew] : unsentNew), ownColor));

  /** Jump to the nearest day, week, month… (the selection's unit) with data, on any track shown. */
  async function jump(dir: "prev" | "next") {
    if (allIds.length === 0) return;
    const r = await (dir === "prev"
      ? api.days({ tracks: allIds, to: range.from, order: "desc", limit: 1 })
      : api.days({ tracks: allIds, from: range.to, limit: 1 }));
    const found = r.items[0]?.day;
    if (found && dayNum(found) <= today) select(rangeAround(dayNum(found), rangeUnit(sel), spanDays, dir));
  }

  // Collections that are on, and their places' and notes' markers.
  const [picked, setPicked] = useState<string[] | null>(readPicked);
  const [picking, setPicking] = useState(false);
  const pick = (next: string[] | null) => {
    setPicked(next);
    setMeta(PICKED_KEY, JSON.stringify(next));
  };
  const collections = useMemo(() => listCollections(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => shownCollections(collections, picked), [collections, picked]);
  const items = useMemo<MapItem[]>(
    () => [
      ...listPlaces().map((p) => ({
        id: p.id,
        kind: "place" as const,
        name: p.name,
        lon: p.lon,
        lat: p.lat,
        collectionIds: p.collectionIds,
        style: p.style,
        pending: p.syncState !== "synced",
      })),
      ...listNotes().map((n) => ({
        id: n.id,
        kind: "note" as const,
        name: n.title || "Note",
        lon: n.lon,
        lat: n.lat,
        collectionIds: n.collectionIds,
        style: n.style,
        pending: n.syncState !== "synced",
      })),
    ],
    [version], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const markers = useMemo(() => markerFeatures(shown, items), [shown, items]);
  const markerImages = useMarkerImages(markers.images);
  // Only markers whose image is ready, so the map never asks for one it can't have yet.
  const readyMarkers = useMemo(
    () => ({
      ...markers.features,
      features: markers.features.features.filter((f) => String(f.properties?.icon) in markerImages),
    }),
    [markers, markerImages],
  );

  useEffect(() => {
    // Fit once per selection, to everything known for it (server lines + local fixes), once loaded.
    if (!mapReady || loading || !localReady || fittedSel.current === selKey) return;
    let w = Infinity,
      s = Infinity,
      e = -Infinity,
      n = -Infinity;
    const take = (p: { lon: number; lat: number }) => {
      w = Math.min(w, p.lon);
      e = Math.max(e, p.lon);
      s = Math.min(s, p.lat);
      n = Math.max(n, p.lat);
    };
    for (const t of serverByTrack) for (const part of t.parts) part.forEach(take);
    localFixes.forEach(take);
    if (w === Infinity) return;
    // A stationary day's points sit within metres of each other, and fitting that zooms past
    // where tiles have anything to draw. Widen to at least MIN_FIT_DEG (~500 m, ≈ zoom 16).
    const cx = (w + e) / 2,
      cy = (s + n) / 2,
      hx = Math.max(e - w, MIN_FIT_DEG) / 2,
      hy = Math.max(n - s, MIN_FIT_DEG) / 2;
    fittedSel.current = selKey;
    camera.current?.fitBounds([cx - hx, cy - hy, cx + hx, cy + hy], {
      padding: { top: controlsTop + CONTROLS_HEIGHT + 16, right: 64, bottom: panelHeight.current + 24, left: 40 },
      duration: 500,
    });
    // serverByTrack is rebuilt each render; serverCount + loading say when its points changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, loading, localReady, selKey, serverCount, localFixes]);

  return (
    // overflow hidden: the closed sheet's calendar waits below the screen's edge.
    <View style={{ flex: 1, overflow: "hidden" }}>
      {focused && <StatusBar style={palette.dark ? "light" : "dark"} />}
      <MapView
        ref={map}
        style={StyleSheet.absoluteFill}
        mapStyle={styleJson}
        attribution={false}
        compass={false}
        logo={false}
        touchPitch={false}
        onRegionIsChanging={(e) => {
          center.current = e.nativeEvent.center;
          bearing.set(e.nativeEvent.bearing);
        }}
        onRegionDidChange={(e) => {
          center.current = e.nativeEvent.center;
          bearing.set(e.nativeEvent.bearing);
        }}
        onDidFinishLoadingMap={() => setMapReady(true)}
        onLongPress={(e) => {
          const [lon, lat] = e.nativeEvent.lngLat;
          setPending({ lon, lat });
        }}>
        <Camera ref={camera} initialViewState={{ center: [134, -26], zoom: 3 }} />
        <GeoJSONSource id="server-track" data={serverLines}>
          <Layer
            id="server-line"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={trackLinePaint(["get", "color"]) as never}
          />
        </GeoJSONSource>
        <GeoJSONSource id="unsent-track" data={unsentLines}>
          <Layer
            id="unsent-casing"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={trackLineCasingPaint(palette) as never}
          />
          <Layer
            id="unsent-line"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={{ ...(trackLinePaint(ownColor) as object), "line-opacity": UNSENT_OPACITY } as never}
          />
        </GeoJSONSource>
        <Images images={markerImages} />
        <GeoJSONSource id="markers" data={readyMarkers}>
          <Layer
            id="markers"
            type="symbol"
            layout={
              {
                "icon-image": ["get", "icon"],
                // Pins stand on their point; discs and dots are centred on it.
                "icon-anchor": ["get", "anchor"],
                "icon-size": MARKER_SIZE_BY_ZOOM,
                "icon-allow-overlap": true,
                "icon-ignore-placement": true,
              } as never
            }
            paint={{ "icon-opacity": ["get", "opacity"] } as never}
          />
          <Layer
            id="marker-labels"
            type="symbol"
            minzoom={12}
            layout={
              {
                "text-field": ["get", "name"],
                "text-font": ["Noto Sans Regular"],
                "text-size": 12,
                "text-offset": [0, 1.1],
                "text-anchor": "top",
                "text-optional": true,
              } as never
            }
            paint={
              { "text-color": palette.labelText, "text-halo-color": palette.labelHalo, "text-halo-width": 1.5 } as never
            }
          />
        </GeoJSONSource>
        {/* Last, so the dot and its heading arrow draw above the lines and markers. */}
        <LocationPuck />
      </MapView>

      <MapControls
        top={controlsTop}
        bearing={bearing}
        onSettings={() => router.push("/settings")}
        onPlaces={() => router.push("/places")}
        onCredits={() => void map.current?.showAttribution()}
        onNorth={() => camera.current?.easeTo({ center: center.current, bearing: 0, duration: 300 })}
      />

      <DaySheet
        sel={sel}
        today={today}
        tz={tz}
        trackIds={allIds}
        trackColors={colorOf}
        onSelect={select}
        onJump={(dir) => void jump(dir)}
        onClosedHeight={(h) => (panelHeight.current = h)}
        buttons={
          <>
            <FAB icon="layers-outline" size="small" onPress={() => setPicking(true)} />
            <FAB
              icon="crosshairs-gps"
              size="small"
              onPress={() => {
                const f = phone.fix;
                if (f) camera.current?.flyTo({ center: [f.lon, f.lat], zoom: 16, duration: 600 });
              }}
            />
          </>
        }>
        <View style={styles.legend}>
          <View style={[styles.swatch, { backgroundColor: ownColor }]} />
          <Text variant="bodySmall">{loading ? "Loading…" : `${formatCount(serverCount)} on server`}</Text>
          <View style={[styles.swatch, { backgroundColor: ownColor, opacity: UNSENT_OPACITY }]} />
          <Text variant="bodySmall">{unsent.length} unsent</Text>
        </View>
        <LiveStats />
      </DaySheet>

      <Portal>
        <Dialog visible={picking} onDismiss={() => setPicking(false)}>
          <Dialog.Title>Collections on the map</Dialog.Title>
          <Dialog.ScrollArea style={styles.pickerArea}>
            <ScrollView>
              {collections.length === 0 && (
                <Text style={styles.pickerEmpty}>No collections yet: they're made on the web and sync here.</Text>
              )}
              {collections.map((c) => {
                const on = shown.some((s) => s.id === c.id);
                const toggle = () =>
                  pick(on ? shown.filter((s) => s.id !== c.id).map((s) => s.id) : [...shown.map((s) => s.id), c.id]);
                return (
                  <List.Item
                    key={c.id}
                    title={c.name}
                    description={c.folderName ?? undefined}
                    onPress={toggle}
                    left={() => (
                      <View
                        style={[
                          styles.pickerSwatch,
                          { backgroundColor: on ? shownColor(c, shown) : (c.color ?? "#adb5bd") },
                        ]}
                      />
                    )}
                    right={() => <Checkbox.Android status={on ? "checked" : "unchecked"} onPress={toggle} />}
                  />
                );
              })}
            </ScrollView>
          </Dialog.ScrollArea>
          <Dialog.Actions>
            <Button onPress={() => pick(null)}>Defaults</Button>
            <Button onPress={() => setPicking(false)}>Done</Button>
          </Dialog.Actions>
        </Dialog>
        <Dialog visible={pending !== null} onDismiss={() => setPending(null)}>
          <Dialog.Title>Add here</Dialog.Title>
          <Dialog.Content>
            <Text>{pending ? `${pending.lat.toFixed(5)}, ${pending.lon.toFixed(5)}` : ""}</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setPending(null)}>Cancel</Button>
            <Button
              onPress={() => {
                const p = pending!;
                setPending(null);
                router.push({ pathname: "/edit", params: { kind: "place", lon: String(p.lon), lat: String(p.lat) } });
              }}>
              Place
            </Button>
            <Button
              mode="contained"
              onPress={() => {
                const p = pending!;
                setPending(null);
                router.push({ pathname: "/edit", params: { kind: "note", lon: String(p.lon), lat: String(p.lat) } });
              }}>
              Note
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingBottom: 4 },
  swatch: { width: 18, height: 4, borderRadius: 2, marginLeft: 6 },
  pickerArea: { maxHeight: 420, paddingHorizontal: 0 },
  pickerEmpty: { padding: 24 },
  pickerSwatch: { width: 14, height: 14, borderRadius: 7, alignSelf: "center", marginLeft: 16 },
});
