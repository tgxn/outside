// Map tab: the day's tracks from the server (every track you can read: your devices, imports and
// tracks shared with you, each in its colour) + this phone's fixes not yet uploaded (the same line in this
// track's colour, faded to UNSENT_OPACITY), notes and places.
// Long-press to add a note or place. Themes come from @outside/map-styles (same as the web).
import {
  Camera,
  type CameraRef,
  GeoJSONSource,
  Layer,
  Map as MapView,
  UserLocation,
} from "@maplibre/maplibre-react-native";
import {
  buildStyle,
  DEFAULT_MAP_CONFIG,
  livePointPaint,
  type MapConfig,
  themeInfo,
  trackLineCasingPaint,
  trackLinePaint,
} from "@outside/map-styles";
import { addDays, dayKey, dayRange, type PointOut } from "@outside/shared";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useFocusEffect } from "expo-router";
import type { Feature, FeatureCollection, LineString, Point } from "geojson";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button, Dialog, FAB, IconButton, Portal, Surface, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { type StoredFix, Tracker } from "../../modules/outside-tracker";
import { listNotes, listPlaces, useDataVersion } from "../../src/content";
import { useMapTheme } from "../../src/mapTheme";
import { usePaired } from "../../src/session";

const GAP_MS = 15 * 60_000;
const MIN_FIT_DEG = 0.005;
/** Unsent fixes continue this phone's line in its own colour, faded so the not-yet-synced part stands apart. */
const UNSENT_OPACITY = 0.4;

type Coord = { ts: number; lon: number; lat: number };

/** Lines split at gaps > GAP_MS; each feature carries `color` for the data-driven paint. */
function lines(coords: Coord[], color: string): Feature<LineString>[] {
  const features: Feature<LineString>[] = [];
  let cur: [number, number][] = [];
  let last = -Infinity;
  const flush = () => {
    if (cur.length > 1)
      features.push({ type: "Feature", properties: { color }, geometry: { type: "LineString", coordinates: cur } });
    cur = [];
  };
  for (const p of coords) {
    if (p.ts - last > GAP_MS) flush();
    cur.push([p.lon, p.lat]);
    last = p.ts;
  }
  flush();
  return features;
}

const collection = (features: Feature<LineString>[]): FeatureCollection<LineString> => ({
  type: "FeatureCollection",
  features,
});

const points = (items: { lon: number; lat: number; kind: string }[]): FeatureCollection<Point> => ({
  type: "FeatureCollection",
  features: items.map((i) => ({
    type: "Feature",
    properties: { kind: i.kind },
    geometry: { type: "Point", coordinates: [i.lon, i.lat] },
  })),
});

export default function MapScreen() {
  const { api, creds } = usePaired();
  const camera = useRef<CameraRef>(null);
  const fittedDay = useRef<string | null>(null);
  // Camera commands sent before the native map has loaded are dropped, so the fit waits for it.
  const [mapReady, setMapReady] = useState(false);
  // Follows the system colour scheme; each scheme's theme is picked in Settings → Map.
  const theme = useMapTheme();
  const [pending, setPending] = useState<{ lon: number; lat: number } | null>(null);
  const [localFixes, setLocalFixes] = useState<StoredFix[]>([]);
  const version = useDataVersion();

  const me = useQuery({ queryKey: ["me"], queryFn: () => api.auth.me() });
  const tz = me.data?.user.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [day, setDay] = useState(() => dayKey(Date.now(), tz));
  const today = dayKey(Date.now(), tz);
  const range = useMemo(() => dayRange(day, tz), [day, tz]);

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

  // Which tracks have data that day, so the phone only asks for those.
  const days = useQuery({
    queryKey: ["days", allIds, day],
    queryFn: () => api.days({ tracks: allIds, from: range.from, to: range.to, byTrack: true }),
    enabled: allIds.length > 0,
  });
  // This phone's track is always asked for: today's day summary may lag behind uploads.
  const dayTrackIds = useMemo(() => {
    const ids = new Set<string>([creds.trackId]);
    for (const d of days.data?.items ?? []) for (const id of Object.keys(d.byTrack ?? {})) ids.add(id);
    return [...ids];
  }, [days.data, creds.trackId]);

  const server = useQueries({
    queries: dayTrackIds.map((id) => ({
      queryKey: ["points", id, day],
      queryFn: () => api.points({ track: id, from: range.from, to: range.to }),
    })),
  });

  const loadLocal = useCallback(async () => {
    setLocalFixes(await Tracker.getFixes(range.from, range.to, 20_000));
  }, [range.from, range.to]);

  useFocusEffect(
    useCallback(() => {
      void loadLocal();
      void queryClient.invalidateQueries({ queryKey: ["points"] });
      void queryClient.invalidateQueries({ queryKey: ["days"] });
      const subs = [
        Tracker.addListener("onFix", () => void loadLocal()),
        // An upload moves fixes from unsent to the server line.
        Tracker.addListener("onUpload", () => {
          void loadLocal();
          void queryClient.invalidateQueries({ queryKey: ["points", creds.trackId] });
        }),
      ];
      return () => subs.forEach((s) => s.remove());
    }, [loadLocal, queryClient, creds.trackId]),
  );

  const style = useMemo(() => buildStyle(theme, mapConfig.data ?? DEFAULT_MAP_CONFIG), [theme, mapConfig.data]);
  // JSON string: MapLibre RN bundles its own copy of the style-spec types.
  const styleJson = useMemo(() => JSON.stringify(style), [style]);
  const palette = themeInfo(theme).palette;

  // Server points per track, in each track's colour.
  const colorOf = useMemo(() => new Map(allTracks.map((t) => [t.id, t.color])), [allTracks]);
  const serverByTrack = dayTrackIds.map((id, i) => ({
    id,
    color: colorOf.get(id) ?? palette.accent,
    points: (server[i]?.data?.points ?? []) as PointOut[],
  }));
  const serverCount = serverByTrack.reduce((n, t) => n + t.points.length, 0);
  const serverLines = collection(serverByTrack.flatMap((t) => lines(t.points, t.color)));
  const loading = tracks.isLoading || days.isLoading || server.some((q) => q.isLoading);

  // Local fixes the server doesn't have yet, joined onto the end of this phone's server line.
  const ownPts = serverByTrack.find((t) => t.id === creds.trackId)?.points ?? [];
  const unsent = localFixes.filter((f) => !f.uploaded);
  const lastServerTs = ownPts.length ? ownPts[ownPts.length - 1]!.ts : -Infinity;
  const unsentNew = unsent.filter((f) => f.ts > lastServerTs);
  const tail = [...(ownPts.length && unsentNew.length ? [ownPts[ownPts.length - 1]!] : []), ...unsentNew];
  const ownColor = colorOf.get(creds.trackId) ?? palette.accent;
  const unsentLines = collection(lines(tail, ownColor));

  /** Jump to the nearest day with data, on any track shown. */
  async function jump(dir: -1 | 1) {
    if (allIds.length === 0) return;
    const r = await (dir < 0
      ? api.days({ tracks: allIds, to: range.from, order: "desc", limit: 1 })
      : api.days({ tracks: allIds, from: range.to, limit: 1 }));
    const next = r.items[0]?.day;
    if (next && next <= today) setDay(next);
  }

  const notes = useMemo(() => listNotes(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const places = useMemo(() => listPlaces(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const markers = useMemo(
    () => points([...notes.map((n) => ({ ...n, kind: "note" })), ...places.map((p) => ({ ...p, kind: "place" }))]),
    [notes, places],
  );

  useEffect(() => {
    // Fit once per day, to everything known for it (server points + local fixes), once loaded.
    const pts = [...serverByTrack.flatMap((t) => t.points), ...localFixes];
    if (!mapReady || loading || fittedDay.current === day || pts.length === 0) return;
    let w = Infinity,
      s = Infinity,
      e = -Infinity,
      n = -Infinity;
    for (const p of pts) {
      w = Math.min(w, p.lon);
      e = Math.max(e, p.lon);
      s = Math.min(s, p.lat);
      n = Math.max(n, p.lat);
    }
    // A stationary day's points sit within metres of each other, and fitting that zooms past
    // where tiles have anything to draw. Widen to at least MIN_FIT_DEG (~500 m, ≈ zoom 16).
    const cx = (w + e) / 2,
      cy = (s + n) / 2,
      hx = Math.max(e - w, MIN_FIT_DEG) / 2,
      hy = Math.max(n - s, MIN_FIT_DEG) / 2;
    fittedDay.current = day;
    camera.current?.fitBounds([cx - hx, cy - hy, cx + hx, cy + hy], {
      padding: { top: 140, right: 40, bottom: 120, left: 40 },
      duration: 500,
    });
    // serverByTrack is rebuilt each render; serverCount + loading say when its points changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, loading, day, serverCount, localFixes]);

  return (
    <View style={{ flex: 1 }}>
      <MapView
        style={StyleSheet.absoluteFill}
        mapStyle={styleJson}
        attribution
        logo={false}
        onDidFinishLoadingMap={() => setMapReady(true)}
        onLongPress={(e) => {
          const [lon, lat] = e.nativeEvent.lngLat;
          setPending({ lon, lat });
        }}>
        <Camera ref={camera} initialViewState={{ center: [134, -26], zoom: 3 }} />
        <UserLocation />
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
        <GeoJSONSource id="markers" data={markers}>
          <Layer
            id="markers"
            type="circle"
            paint={
              {
                ...(livePointPaint(palette.accent, palette) as object),
                "circle-radius": 6,
                "circle-color": ["match", ["get", "kind"], "place", "#1c7ed6", palette.accent],
              } as never
            }
          />
        </GeoJSONSource>
      </MapView>

      <SafeAreaView edges={["top"]} pointerEvents="box-none" style={styles.top}>
        <Surface style={styles.panel} elevation={2}>
          <View style={styles.dayRow}>
            <IconButton icon="chevron-double-left" size={20} onPress={() => void jump(-1)} />
            <IconButton icon="chevron-left" size={20} onPress={() => setDay((d) => addDays(d, -1))} />
            <Text variant="titleSmall" style={{ flex: 1, textAlign: "center" }}>
              {day === today ? "Today" : day}
            </Text>
            <IconButton
              icon="chevron-right"
              size={20}
              disabled={day >= today}
              onPress={() => setDay((d) => addDays(d, 1))}
            />
            <IconButton icon="chevron-double-right" size={20} disabled={day >= today} onPress={() => void jump(1)} />
          </View>
          <View style={styles.legend}>
            <View style={[styles.swatch, { backgroundColor: ownColor }]} />
            <Text variant="bodySmall">{loading ? "Loading…" : `${serverCount} on server`}</Text>
            <View style={[styles.swatch, { backgroundColor: ownColor, opacity: UNSENT_OPACITY }]} />
            <Text variant="bodySmall">{unsent.length} unsent</Text>
          </View>
        </Surface>
      </SafeAreaView>

      <FAB
        icon="crosshairs-gps"
        style={styles.fab}
        size="small"
        onPress={async () => {
          const s = await Tracker.getStatus();
          if (s.lastFix) camera.current?.flyTo({ center: [s.lastFix.lon, s.lastFix.lat], zoom: 16, duration: 600 });
        }}
      />

      <Portal>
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
  top: { position: "absolute", top: 0, left: 0, right: 0, padding: 12 },
  panel: { borderRadius: 16, padding: 8, gap: 4 },
  dayRow: { flexDirection: "row", alignItems: "center" },
  legend: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingBottom: 4 },
  swatch: { width: 18, height: 4, borderRadius: 2, marginLeft: 6 },
  fab: { position: "absolute", right: 16, bottom: 24 },
});
