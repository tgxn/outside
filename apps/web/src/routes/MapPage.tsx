// The map (docs/16-maps-and-library.md#map-page). Three tiers, bottom to top: the base map (theme),
// map data (layers, places) and timelines (location history). Any number of maps can be switched on
// at once and stack like layers; the personal map is on by default.
import {
  ActionIcon,
  Box,
  Button,
  Checkbox,
  ColorInput,
  ColorSwatch,
  Group,
  Menu,
  Modal,
  SegmentedControl,
  Select,
  Slider,
  Stack,
  Switch,
  Tabs,
  Text,
  Tooltip,
} from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  ApiError,
  dayKey,
  dayRange,
  MARKER_ICONS,
  TRACK_COLORS,
  type MapDetail,
  type MapItemStyle,
  type MarkerIcon,
  type Track,
} from "@outside/shared";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, notifyError, qk } from "../api";
import { useUser } from "../auth";
import { formatCount } from "../format";
import { LibraryBrowser } from "../library/LibraryBrowser";
import { useMapTheme } from "../map/mapTheme";
import { ICON_GLYPH } from "../map/markers";
import { MapPicker } from "../map/MapPicker";
import { MapView } from "../map/MapView";
import { asCollection, featureBounds, type Overlay } from "../map/overlays";
import { PlaceModal, useLibrary } from "../places/common";
import { ListPicker } from "../places/ListPicker";
import { type ListPlace, PlacesList, type ShownList } from "../places/PlacesList";
import { PanelSection, SidePanel } from "../layout/SidePanel";
import { PlaceActions } from "../places/PlaceActions";
import { MODES } from "../map/activity";
import {
  type ColorBy,
  ELEVATION_COLORS,
  elevationDomain,
  lineAltitudes,
  SPEED_BANDS,
  SPEED_CAP_KMH,
  speedBandLabel,
} from "../map/trackColor";
import { VisitList } from "../map/VisitList";
import { dayKeyOf, dayNum, rangeAround, rangeUnit, Timeline, type DayRangeSel } from "../map/Timeline";
import { itemKey, placeQuery, POINTS_MAX_DAYS, useMapContent, type ViewItem } from "../map/useMapContent";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const POINT_KINDS = new Set(["layer", "tag", "tag_group", "place", "own_content"]);
const LINE_KINDS = new Set(["track", "segments", "layer"]);

function monthYear(ms: number, tz: string): string {
  return new Date(ms).toLocaleDateString(undefined, { timeZone: tz, year: "numeric", month: "short" });
}

function itemDetail(item: ViewItem, counts: Map<string, number>, tz: string, unit: string, manyMaps: boolean): string {
  const from = manyMaps ? ` · ${item.mapName}` : "";
  switch (item.kind) {
    case "track": {
      const n = counts.get(item.refId ?? "");
      const span = item.from && item.to ? `${monthYear(item.from, tz)}–${monthYear(item.to, tz)}` : "no points yet";
      return (n === undefined ? span : `${formatCount(n)} ${unit} shown · ${span}`) + from;
    }
    case "segments":
      return `${formatCount(item.count ?? 0)} visits & trips (shown for up to a month)${from}`;
    case "layer":
      return `${formatCount(item.count ?? 0)} features${from}`;
    default:
      return `${formatCount(item.count ?? 0)} ${item.count === 1 ? "place" : "places"}${from}`;
  }
}

const daySel = (ms: number, tz: string): DayRangeSel => {
  const n = dayNum(dayKey(ms, tz));
  return { from: n, to: n };
};

export function MapPage() {
  const user = useUser();
  const tz = user.timezone;
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const today = dayKey(Date.now(), tz);
  const todayNum = dayNum(today);
  // ?day=YYYY-MM-DD or ?from=…&to=… opens a given day or range (e.g. "view on map" from an import).
  const [selection, setSelection] = useState<DayRangeSel>(() => {
    const d = params.get("day");
    const f = params.get("from");
    const t = params.get("to");
    if (f && t && DAY_RE.test(f) && DAY_RE.test(t)) return { from: dayNum(f), to: dayNum(t) };
    const one = d && DAY_RE.test(d) ? dayNum(d) : todayNum;
    return { from: one, to: one };
  });
  // Until you pick something, the map opens on the latest day that has data.
  const picked = useRef(params.has("day") || params.has("from"));
  // Follows the colour scheme; picked in the user menu → Appearance.
  const theme = useMapTheme();
  const [enabledIds, setEnabledIds] = useLocalStorage<string[] | null>({
    key: "outside.map.enabled",
    defaultValue: null,
  });
  // Timelines (personal map): your own tracks are on unless you turn them off, shared ones off unless you turn them on.
  const [trackVis, setTrackVis] = useLocalStorage<Record<string, boolean>>({
    key: "outside.map.timelines",
    defaultValue: {},
  });
  const [colorBy, setColorBy] = useLocalStorage<ColorBy>({ key: "outside.map.colorBy", defaultValue: "track" });
  const [showVisits, setShowVisits] = useLocalStorage<boolean>({ key: "outside.map.visits", defaultValue: true });
  const [focus, setFocus] = useState<{ key: number; bounds: [number, number, number, number] } | null>(null);
  const [adding, setAdding] = useState(false);
  const [styling, setStyling] = useState<{ items: ViewItem[]; title: string } | null>(null);

  const maps = useQuery({ queryKey: qk.maps, queryFn: () => api.maps.list() });
  const tracks = useQuery({ queryKey: qk.tracks, queryFn: () => api.tracks.list() });
  const live = useQuery({ queryKey: qk.live, queryFn: () => api.live.current() });

  // ?map=<id> opens with just that map; otherwise the maps you had on (the personal map at first).
  const allMaps = maps.data?.items ?? [];
  const personal = allMaps.find((m) => m.kind === "personal");
  const urlMap = params.get("map");
  const enabled = (
    urlMap && allMaps.some((m) => m.id === urlMap) ? [urlMap] : (enabledIds ?? (personal ? [personal.id] : []))
  ).filter((id) => allMaps.some((m) => m.id === id));
  const details = useQueries({
    queries: enabled.map((id) => ({ queryKey: qk.map(id), queryFn: () => api.maps.get(id) })),
  });
  const enabledMaps = details.map((q) => q.data).filter((m): m is MapDetail => m !== undefined);

  function setMaps(ids: string[]) {
    setEnabledIds(ids);
    if (urlMap) {
      const p = new URLSearchParams(params);
      p.delete("map");
      setParams(p, { replace: true });
    }
  }

  const sel = useMemo(
    () => ({
      fromDay: dayKeyOf(selection.from),
      toDay: dayKeyOf(selection.to),
      days: selection.to - selection.from + 1,
    }),
    [selection.from, selection.to],
  );
  // Timelines belong to the personal map: every track you can read, shown only while it's on.
  const allTracks = tracks.data?.items ?? [];
  const personalOn = personal !== undefined && enabled.includes(personal.id);
  const trackOn = (t: Track) => trackVis[t.id] ?? t.ownerId === user.id;
  const timelineTracks = personalOn ? allTracks.filter(trackOn) : [];
  const content = useMapContent(enabledMaps, allTracks, timelineTracks, showVisits, colorBy, sel, tz);

  // ?place=<id> (Show on map, from the Places page): draw that place on top and fly to it.
  const placeParam = params.get("place");
  const shownPlace = useQuery({
    queryKey: qk.places({ place: placeParam }),
    queryFn: () => api.places({ place: placeParam! }),
    enabled: !!placeParam,
  });
  const placeOverlay: Overlay | null =
    placeParam && shownPlace.data
      ? { id: `shown-place-${placeParam}`, kind: "places", color: "#e8590c", data: asCollection(shownPlace.data) }
      : null;
  const flownTo = useRef<string | null>(null);
  useEffect(() => {
    // After the map's own fit to the day's data, so that doesn't pull the view away again.
    const g = shownPlace.data?.features[0]?.geometry;
    if (!placeParam || flownTo.current === placeParam || content.loading || g?.type !== "Point") return;
    const [lon, lat] = g.coordinates as [number, number];
    flownTo.current = placeParam;
    setFocus({ key: Date.now(), bounds: [lon - 0.004, lat - 0.004, lon + 0.004, lat + 0.004] });
  }, [placeParam, shownPlace.data, content.loading]);
  const [addAt, setAddAt] = useState<{ lat: number; lon: number } | null>(null);

  // Place lists on the map are the personal map's list items (so they stay on, everywhere): the Lists
  // picker adds or shows/hides them, imports put "Saved places" and favourites there by default, and
  // ?lists=<id,…> (Show on map, from the Places page) puts those on and fits to them. Their places are
  // listed in a sidebar.
  const lib = useLibrary();
  const personalDetail = useQuery({
    queryKey: qk.map(personal?.id ?? ""),
    queryFn: () => api.maps.get(personal!.id),
    enabled: !!personal,
  });
  const listItems = (personalDetail.data?.items ?? []).filter((i) => i.kind === "tag" && i.refId);
  // Only drawn while the personal map is on (picking a list turns it on).
  const shownLists = useMemo(
    () =>
      personalOn
        ? (lib.data?.tags ?? []).filter((t) =>
            (personalDetail.data?.items ?? []).some((i) => i.kind === "tag" && i.refId === t.id && i.visible),
          )
        : [],
    [personalOn, lib.data, personalDetail.data],
  );
  const [fitLists, setFitLists] = useState(false);
  const [rightTab, setRightTab] = useLocalStorage<string>({ key: "outside.map.rightTab", defaultValue: "places" });
  async function showLists(ids: string[], fit: boolean) {
    if (!personal) return;
    try {
      for (const t of lib.data?.tags ?? []) {
        const item = listItems.find((i) => i.refId === t.id);
        const on = ids.includes(t.id);
        if (on && !item) await api.maps.addItem(personal.id, { kind: "tag", refId: t.id });
        else if (item && item.visible !== on) await api.maps.updateItem(personal.id, item.id, { visible: on });
      }
    } catch (err) {
      notifyError(err, "Couldn't change the lists on your map");
    }
    await queryClient.invalidateQueries({ queryKey: qk.maps });
    if (ids.length > 0) {
      if (!enabled.includes(personal.id)) setMaps([...enabled, personal.id]);
      setRightTab("places");
      if (fit) setFitLists(true);
    }
  }
  const listsParam = params.get("lists");
  useEffect(() => {
    if (!listsParam || !personalDetail.data || !lib.data) return;
    const ids = listsParam.split(",").filter(Boolean);
    setParams(
      (p) => {
        p.delete("lists");
        return p;
      },
      { replace: true },
    );
    void showLists([...new Set([...shownLists.map((t) => t.id), ...ids])], true);
  }, [listsParam, personalDetail.data, lib.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // Every set of places on the personal map (lists, whole groups, your own places) is a "list" here:
  // they're grouped under Lists in the panel, and their places fill the sidebar. Same queries as the
  // map's own (shared cache).
  const placeItems = useMemo(
    () => (personalOn ? (personalDetail.data?.items ?? []).filter((i) => i.visible && placeQuery(i) !== null) : []),
    [personalOn, personalDetail.data],
  );
  const sidebarLists: ShownList[] = placeItems.map((i) => ({
    id: i.id,
    name: i.name.split(" ▸ ").pop() ?? i.name,
    color: i.style?.color ?? i.color,
    icon: i.style?.icon ?? lib.data?.tags.find((t) => t.id === i.refId)?.icon ?? null,
  }));
  const listQueries = useQueries({
    queries: placeItems.map((i) => {
      const q = placeQuery(i)!;
      return { queryKey: qk.places(q), queryFn: () => api.places(q) };
    }),
  });
  const listPlaces = useMemo(() => {
    const byId = new Map<string, ListPlace>();
    placeItems.forEach((_, i) => {
      const list = sidebarLists[i]!;
      for (const f of listQueries[i]?.data?.features ?? []) {
        if (f.geometry.type !== "Point" || typeof f.properties.id !== "string") continue;
        const [lon, lat] = f.geometry.coordinates as [number, number];
        const cur = byId.get(f.properties.id) ?? { id: f.properties.id, lon, lat, props: f.properties, lists: [] };
        if (!cur.lists.some((l) => l.id === list.id)) cur.lists.push(list);
        byId.set(cur.id, cur);
      }
    });
    return [...byId.values()];
  }, [placeItems, sidebarLists, listQueries]);
  const listsLoading = listQueries.some((q) => q.isLoading);
  useEffect(() => {
    // A list just put on the map: fit the view to the shown lists' places.
    if (!fitLists || listsLoading || placeItems.length === 0) return;
    setFitLists(false);
    const b = featureBounds(listQueries.flatMap((q) => (q.data ? [asCollection(q.data)] : [])));
    if (b) setFocus({ key: Date.now(), bounds: b });
  }, [fitLists, listsLoading, placeItems.length, listQueries]);
  const [openPlace, setOpenPlace] = useState<{
    key: number;
    lon: number;
    lat: number;
    props: Record<string, unknown>;
  } | null>(null);
  const counts = new Map(
    content.data.length > 0
      ? content.data.map((d) => [d.track.id, d.points.length])
      : content.lines.map((l) => [l.track.id, l.data.features.length]),
  );
  const liveItems = (live.data?.items ?? []).filter((p) => content.trackIds.includes(p.trackId));
  // The personal map's places (lists, groups, your own) are under Lists, so not repeated under Map data.
  const isPersonalPlaces = (i: ViewItem) => i.mapId === personal?.id && placeQuery(i) !== null;
  const listRows = content.items.filter(isPersonalPlaces);
  const dataItems = content.items.filter((i) => !isPersonalPlaces(i));
  const elevation =
    colorBy === "elevation"
      ? elevationDomain(
          content.data.map((d) => d.points),
          lineAltitudes(content.lines.map((l) => l.data)),
        )
      : null;

  // The timeline's histogram: every day with data across the shown tracks' whole history.
  const shown = (tracks.data?.items ?? []).filter((t) => content.trackIds.includes(t.id));
  const extent = useMemo<DayRangeSel | null>(() => {
    const firsts = shown.map((t) => t.firstTs).filter((v): v is number => v !== null);
    const lasts = shown.map((t) => t.lastTs).filter((v): v is number => v !== null);
    if (firsts.length === 0) return null;
    return { from: dayNum(dayKey(Math.min(...firsts), tz)), to: dayNum(dayKey(Math.max(...lasts), tz)) };
  }, [shown, tz]);
  const histogram = useQuery({
    queryKey: ["histogram", content.trackIds.join(","), extent?.from, extent?.to],
    queryFn: () =>
      api.days({
        tracks: content.trackIds,
        from: dayRange(dayKeyOf(extent!.from), tz).from,
        to: dayRange(dayKeyOf(extent!.to), tz).to,
        byTrack: true,
        limit: 20_000,
      }),
    enabled: content.trackIds.length > 0 && extent !== null,
    staleTime: 60_000,
  });
  const trackColor = new Map([...content.data, ...content.lines].map((d) => [d.track.id, d.track.color]));
  const colors = Object.fromEntries(shown.map((t) => [t.id, trackColor.get(t.id) ?? t.color]));

  // Open on the latest day with data when today has none (and you haven't picked anything).
  const histDays = histogram.data?.items;
  if (!picked.current && histDays && histDays.length > 0 && !histDays.some((d) => d.day === dayKeyOf(selection.to))) {
    const last = dayNum(histDays[histDays.length - 1]!.day);
    picked.current = true;
    setSelection({ from: last, to: last });
  }

  function select(next: DayRangeSel) {
    picked.current = true;
    setSelection(next);
    const p = new URLSearchParams(params);
    p.delete("day");
    p.set("from", dayKeyOf(next.from));
    p.set("to", dayKeyOf(next.to));
    setParams(p, { replace: true });
  }

  async function jump(dir: "prev" | "next") {
    if (content.trackIds.length === 0) return;
    const r = { from: dayRange(dayKeyOf(selection.from), tz).from, to: dayRange(dayKeyOf(selection.to), tz).to };
    try {
      const res =
        dir === "prev"
          ? await api.days({ tracks: content.trackIds, to: r.from, order: "desc", limit: 1 })
          : await api.days({ tracks: content.trackIds, from: r.to, limit: 1 });
      // Keep the unit: from a month, jump to the previous/next month with data, and so on.
      const found = res.items[0];
      if (found) select(rangeAround(dayNum(found.day), rangeUnit(selection), selection.to - selection.from + 1, dir));
    } catch (err) {
      notifyError(err);
    }
  }

  const invalidateMaps = () => void queryClient.invalidateQueries({ queryKey: qk.maps });
  const toggleItem = useMutation({
    mutationFn: (i: ViewItem) => api.maps.updateItem(i.mapId, i.id, { visible: !i.visible }),
    onSuccess: invalidateMaps,
    onError: (err) => notifyError(err),
  });
  const removeItem = useMutation({
    mutationFn: (i: ViewItem) => api.maps.removeItem(i.mapId, i.id),
    onSuccess: invalidateMaps,
    onError: (err) => notifyError(err),
  });

  const trackOf = (id: string | null): Track | undefined => tracks.data?.items.find((t) => t.id === id);
  const manyMaps = enabledMaps.length > 1;

  const itemRow = (item: ViewItem) => {
    const track = item.kind === "track" ? trackOf(item.refId) : undefined;
    const icon = item.style?.icon;
    return (
      <Group key={`${item.mapId}:${item.id}`} gap="xs" wrap="nowrap" align="flex-start">
        <Checkbox
          checked={item.visible}
          onChange={() => toggleItem.mutate(item)}
          aria-label={`Show ${item.name}`}
          mt={2}
        />
        {icon && icon !== "dot" ? (
          <Text c={item.color ?? undefined} fz={14} lh="18px" w={14} ta="center" mt={1}>
            {ICON_GLYPH[icon]}
          </Text>
        ) : (
          <ColorSwatch color={item.color ?? "#868e96"} size={14} mt={3} />
        )}
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={600} truncate>
            {item.name}
          </Text>
          <Text size="xs" c="dimmed">
            {itemDetail(item, counts, tz, content.lod ? "days" : "points", manyMaps)}
          </Text>
        </Box>
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="subtle" size="sm" aria-label={`${item.name} options`}>
              ⋯
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={() => setStyling({ items: [item], title: item.name })}>Style…</Menu.Item>
            {track?.firstTs && (
              <Menu.Item onClick={() => select(daySel(track.firstTs!, tz))}>Go to first day</Menu.Item>
            )}
            {track?.lastTs && <Menu.Item onClick={() => select(daySel(track.lastTs!, tz))}>Go to last day</Menu.Item>}
            <Menu.Item color="red" onClick={() => removeItem.mutate(item)}>
              Remove from {item.mapName}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
    );
  };

  const pickPlace = (pl: ListPlace) => {
    setFocus({ key: Date.now(), bounds: [pl.lon - 0.003, pl.lat - 0.003, pl.lon + 0.003, pl.lat + 0.003] });
    setOpenPlace({ key: Date.now(), lon: pl.lon, lat: pl.lat, props: pl.props });
  };
  const ownOn = allTracks.filter((t) => t.ownerId === user.id && trackOn(t)).length;

  return (
    // Panels dock to the screen's edges with the map between them; the timeline bar runs along the
    // bottom, full width, when there are tracks.
    <Box h="100%" style={{ display: "flex", flexDirection: "column" }}>
      <Box style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <SidePanel side="left" id="map-left" title="Map">
          <Stack gap="md">
            <PanelSection
              id="maps"
              title="Maps"
              summary={
                allMaps
                  .filter((m) => enabled.includes(m.id))
                  .map((m) => m.name)
                  .join(", ") || "none"
              }
              extra={
                <Tooltip label="Library: all your maps, layers, lists and tracks">
                  <Button size="compact-xs" variant="subtle" component={Link} to="/library">
                    Library
                  </Button>
                </Tooltip>
              }>
              <MapPicker maps={allMaps} value={enabled} onChange={setMaps} />
            </PanelSection>

            {personalOn && (
              <PanelSection
                id="tracks"
                title="Tracks"
                summary={`${ownOn} on`}
                extra={
                  <Button size="compact-xs" variant="subtle" component={Link} to="/tracks">
                    Manage
                  </Button>
                }>
                <SegmentedControl
                  size="xs"
                  fullWidth
                  value={colorBy}
                  onChange={(v) => setColorBy(v as ColorBy)}
                  data={[
                    { value: "track", label: "Track" },
                    { value: "speed", label: "Speed" },
                    { value: "elevation", label: "Elevation" },
                    { value: "activity", label: "Activity" },
                  ]}
                />
                <ColorLegend by={colorBy} elevation={elevation} activityAvailable={content.visitsAvailable} />
                <Timelines
                  tracks={allTracks}
                  isOn={trackOn}
                  userId={user.id}
                  counts={counts}
                  unit={content.lod ? "days" : "points"}
                  tz={tz}
                  onToggle={(t) => setTrackVis({ ...trackVis, [t.id]: !trackOn(t) })}
                  onOnly={(t) => setTrackVis(Object.fromEntries(allTracks.map((x) => [x.id, x.id === t.id])))}
                  onGo={(ms) => select(daySel(ms, tz))}
                />
                {/* Visits & trips belong to the tracks: drawn on them, listed in the right-hand panel. */}
                <Group justify="space-between" wrap="nowrap" mt={4}>
                  <Text size="sm">Visits & trips</Text>
                  <Switch
                    size="xs"
                    checked={showVisits}
                    onChange={(e) => setShowVisits(e.currentTarget.checked)}
                    aria-label="Show visits & trips"
                  />
                </Group>
                {content.trackIds.length > 0 && (
                  <Text size="xs" c="dimmed">
                    {content.lod
                      ? `Day lines (${content.lod === "hi" ? "full" : content.lod === "mid" ? "medium" : "overview"} detail), cleaned by processing.`
                      : `Processed points (up to ${POINTS_MAX_DAYS} days at full detail). Tune the cleaning under Tracks → Processing.`}
                  </Text>
                )}
              </PanelSection>
            )}

            <PanelSection
              id="lists"
              title="Lists"
              summary={`${placeItems.length} on`}
              extra={
                <Button size="compact-xs" variant="subtle" component={Link} to="/places">
                  Places
                </Button>
              }>
              <ListPicker
                tags={lib.data?.tags ?? []}
                value={shownLists.map((t) => t.id)}
                // Fit to what was just added (not when a list is taken away).
                onChange={(ids) =>
                  void showLists(
                    ids,
                    ids.some((id) => !shownLists.some((t) => t.id === id)),
                  )
                }
              />
              {/* What's on the personal map: lists, whole groups, your own places (tick to show/hide). */}
              {listRows.map(itemRow)}
            </PanelSection>

            <PanelSection
              id="map-data"
              title="Map data"
              summary={`${dataItems.length} items`}
              extra={
                <Button
                  size="compact-xs"
                  variant="subtle"
                  onClick={() => setAdding(true)}
                  disabled={enabledMaps.length === 0}>
                  + Add
                </Button>
              }>
              {dataItems.length === 0 ? (
                <Text size="xs" c="dimmed">
                  No layers or visits on these maps. Places are under Lists.
                </Text>
              ) : (
                <>
                  {dataItems.length > 1 && (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      onClick={() => setStyling({ items: dataItems, title: "all map data" })}>
                      Style all
                    </Button>
                  )}
                  {dataItems.map(itemRow)}
                </>
              )}
            </PanelSection>
          </Stack>
        </SidePanel>

        <Box pos="relative" style={{ flex: 1, minWidth: 0 }}>
          <MapView
            theme={theme}
            data={content.data}
            lines={content.lines}
            overlays={placeOverlay ? [...content.overlays, placeOverlay] : content.overlays}
            open={openPlace}
            live={liveItems}
            timezone={tz}
            focus={focus}
            colorBy={colorBy}
            elevation={elevation}
            placeActions={({ props, lon, lat, close }) => (
              <PlaceActions props={props} lon={lon} lat={lat} onDone={close} />
            )}
            onAddPlace={setAddAt}
            fitKey={`${enabled.join(",")}|${selection.from}-${selection.to}|${content.trackIds.join(",")}|${content.overlays.map((o) => o.id).join(",")}`}
          />
        </Box>

        <SidePanel side="right" id="map-right" title="Details" width={310}>
          <Tabs value={rightTab} onChange={(v) => setRightTab(v ?? "places")} keepMounted={false}>
            <Tabs.List grow mb="sm">
              <Tabs.Tab value="places">
                Places{listPlaces.length ? ` (${formatCount(listPlaces.length)})` : ""}
              </Tabs.Tab>
              <Tabs.Tab value="visits">Visits & trips</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="places">
              <PlacesList lists={sidebarLists} places={listPlaces} loading={listsLoading} onPick={pickPlace} />
            </Tabs.Panel>
            <Tabs.Panel value="visits">
              {!personalOn ? (
                <Text size="sm" c="dimmed">
                  Visits & trips come with your tracks, on the Personal map.
                </Text>
              ) : !showVisits ? (
                <Text size="sm" c="dimmed">
                  Visits & trips are switched off (under Tracks).
                </Text>
              ) : content.visitsAvailable ? (
                <VisitList
                  visits={content.visits}
                  tz={tz}
                  multiDay={selection.to > selection.from}
                  onPick={(bounds) => setFocus({ key: Date.now(), bounds })}
                />
              ) : (
                <Text size="sm" c="dimmed">
                  Pick a month or less to see visits & trips.
                </Text>
              )}
            </Tabs.Panel>
          </Tabs>
        </SidePanel>
      </Box>

      {content.trackIds.length > 0 && (
        <Timeline
          // A different set of tracks starts the timeline's zoom afresh.
          key={content.trackIds.join(",")}
          days={histogram.data?.items ?? []}
          colors={colors}
          extent={extent}
          selection={selection}
          onSelect={select}
          onJump={(dir) => void jump(dir)}
          today={todayNum}
          loading={content.loading}
        />
      )}

      {addAt && (
        <PlaceModal
          at={addAt}
          onClose={(p) => {
            setAddAt(null);
            // New places are yours ("My places & notes" on the personal map).
            if (p) notifications.show({ message: `Added “${p.name}” to My places` });
          }}
        />
      )}
      {enabledMaps.length > 0 && (
        <AddToMapModal maps={enabledMaps} opened={adding} onClose={() => setAdding(false)} onAdded={invalidateMaps} />
      )}
      {styling && (
        <StyleModal
          title={styling.title}
          items={styling.items}
          onClose={() => setStyling(null)}
          onSaved={() => {
            setStyling(null);
            invalidateMaps();
          }}
        />
      )}
    </Box>
  );
}

function StyleModal({
  title,
  items,
  onClose,
  onSaved,
}: {
  title: string;
  items: ViewItem[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const first = items[0]!;
  const [color, setColor] = useState<string>(first.style?.color ?? (items.length === 1 ? (first.color ?? "") : ""));
  const [opacity, setOpacity] = useState(first.style?.opacity ?? 1);
  const [icon, setIcon] = useState<MarkerIcon | "">(first.style?.icon ?? "");
  const [size, setSize] = useState(first.style?.size ?? 1);
  const [width, setWidth] = useState(first.style?.width ?? 3);
  const hasPoints = items.some((i) => POINT_KINDS.has(i.kind));
  const hasLines = items.some((i) => LINE_KINDS.has(i.kind));

  const save = useMutation({
    mutationFn: async (reset: boolean) => {
      for (const i of items) {
        const style: MapItemStyle | null = reset
          ? null
          : {
              // With several items and no colour chosen, each keeps its own.
              ...(color ? { color } : items.length > 1 && i.style?.color ? { color: i.style.color } : {}),
              ...(opacity !== 1 ? { opacity } : {}),
              ...(POINT_KINDS.has(i.kind) && icon ? { icon } : {}),
              ...(POINT_KINDS.has(i.kind) && size !== 1 ? { size } : {}),
              ...(LINE_KINDS.has(i.kind) && width !== 3 ? { width } : {}),
            };
        await api.maps.updateItem(i.mapId, i.id, { style });
      }
    },
    onSuccess: onSaved,
    onError: (err) => notifyError(err),
  });

  return (
    <Modal opened onClose={onClose} title={`Style ${title}`}>
      <Stack>
        {items.length > 1 && (
          <Text size="xs" c="dimmed">
            Applies to {items.length} items. Leave the colour empty to keep each item&apos;s own.
          </Text>
        )}
        <ColorInput
          label="Colour"
          placeholder={items.length > 1 ? "Keep each item's colour" : "Default"}
          value={color}
          onChange={setColor}
          swatches={[...TRACK_COLORS]}
          format="hex"
        />
        {hasPoints && (
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Marker
            </Text>
            <SegmentedControl
              size="xs"
              value={icon || "auto"}
              onChange={(v) => setIcon(v === "auto" ? "" : (v as MarkerIcon))}
              data={[
                { value: "auto", label: "Auto" },
                ...MARKER_ICONS.map((i) => ({ value: i, label: ICON_GLYPH[i] })),
              ]}
            />
            <Text size="xs" c="dimmed">
              Auto: starred places get a star, everything else a dot.
            </Text>
            <Text size="sm" fw={500} mt="xs">
              Marker size
            </Text>
            <Slider min={0.5} max={2.5} step={0.1} value={size} onChange={setSize} label={(v) => `${v.toFixed(1)}×`} />
          </Stack>
        )}
        {hasLines && (
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Line width
            </Text>
            <Slider min={1} max={10} step={0.5} value={width} onChange={setWidth} label={(v) => `${v}px`} />
          </Stack>
        )}
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Opacity
          </Text>
          <Slider
            min={0.1}
            max={1}
            step={0.05}
            value={opacity}
            onChange={setOpacity}
            label={(v) => `${Math.round(v * 100)}%`}
          />
        </Stack>
        <Group justify="space-between">
          <Button variant="subtle" color="gray" onClick={() => save.mutate(true)} loading={save.isPending}>
            Reset to defaults
          </Button>
          <Button onClick={() => save.mutate(false)} loading={save.isPending}>
            Apply
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function AddToMapModal({
  maps,
  opened,
  onClose,
  onAdded,
}: {
  maps: MapDetail[];
  opened: boolean;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [target, setTarget] = useState<string>(maps[0]!.id);
  const map = maps.find((m) => m.id === target) ?? maps[0]!;
  const onMap = new Set(map.items.map(itemKey));
  const add = useMutation({
    mutationFn: (item: Parameters<typeof api.maps.addItem>[1]) => api.maps.addItem(map.id, item),
    onSuccess: onAdded,
    onError: (err) => (err instanceof ApiError && err.status === 409 ? onAdded() : notifyError(err)),
  });
  return (
    <Modal opened={opened} onClose={onClose} title="Add to a map" size="lg">
      <Stack>
        <Select
          label="Map"
          allowDeselect={false}
          value={map.id}
          onChange={(v) => v && setTarget(v)}
          data={maps.map((m) => ({ value: m.id, label: m.name }))}
        />
        <LibraryBrowser
          action={(e) =>
            onMap.has(itemKey(e.item)) ? (
              <Text size="xs" c="dimmed">
                On map
              </Text>
            ) : (
              <Button size="compact-sm" variant="light" loading={add.isPending} onClick={() => add.mutate(e.item)}>
                Add
              </Button>
            )
          }
        />
      </Stack>
    </Modal>
  );
}

/** The personal map's timelines: every track you can read, yours first, each with a toggle. */
function Timelines(props: {
  tracks: Track[];
  isOn: (t: Track) => boolean;
  userId: string;
  counts: Map<string, number>;
  unit: string;
  tz: string;
  onToggle: (t: Track) => void;
  onOnly: (t: Track) => void;
  onGo: (ms: number) => void;
}) {
  const { tracks, isOn, userId, counts, unit, tz, onToggle, onOnly, onGo } = props;
  const own = tracks.filter((t) => t.ownerId === userId);
  const shared = tracks.filter((t) => t.ownerId !== userId);
  const row = (t: Track) => {
    const n = counts.get(t.id);
    const span = t.firstTs && t.lastTs ? `${monthYear(t.firstTs, tz)}–${monthYear(t.lastTs, tz)}` : "no points yet";
    return (
      <Group key={t.id} gap="xs" wrap="nowrap" align="flex-start">
        <Checkbox checked={isOn(t)} onChange={() => onToggle(t)} aria-label={`Show ${t.name}`} mt={2} />
        <ColorSwatch color={t.color} size={14} mt={3} />
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Text size="sm" fw={600} truncate>
            {t.name}
          </Text>
          <Text size="xs" c="dimmed">
            {isOn(t) && n !== undefined ? `${formatCount(n)} ${unit} shown · ${span}` : span}
          </Text>
        </Box>
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="subtle" size="sm" aria-label={`${t.name} options`}>
              ⋯
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={() => onOnly(t)}>Show only this</Menu.Item>
            {t.firstTs && <Menu.Item onClick={() => onGo(t.firstTs!)}>Go to first day</Menu.Item>}
            {t.lastTs && <Menu.Item onClick={() => onGo(t.lastTs!)}>Go to last day</Menu.Item>}
            <Menu.Item component={Link} to="/tracks">
              Colour, name & sharing…
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
    );
  };
  return (
    <Stack gap={6}>
      {tracks.length === 0 && (
        <Text size="xs" c="dimmed">
          No tracks yet. Add a device or import your history.
        </Text>
      )}
      {own.map(row)}
      {shared.length > 0 && (
        <Text size="xs" c="dimmed" mt={4}>
          Shared with you
        </Text>
      )}
      {shared.map(row)}
    </Stack>
  );
}

/** What the speed or elevation colours mean. */
function ColorLegend({
  by,
  elevation,
  activityAvailable,
}: {
  by: ColorBy;
  elevation: [number, number] | null;
  activityAvailable: boolean;
}) {
  if (by === "track") return null;
  if (by === "activity")
    return activityAvailable ? (
      <Stack gap={2}>
        <Group gap={8} style={{ rowGap: 2 }}>
          {MODES.map((m) => (
            <Group key={m.key} gap={4} wrap="nowrap">
              <Box w={14} h={4} style={{ borderRadius: 2, background: m.color }} />
              <Text size="xs">{m.label}</Text>
            </Group>
          ))}
        </Group>
        <Text size="xs" c="dimmed">
          Google Timeline's mode where there is one, otherwise what processing found from speed.
        </Text>
      </Stack>
    ) : (
      <Text size="xs" c="dimmed">
        Activity needs a month or less; longer ranges use the track colour.
      </Text>
    );
  if (by === "elevation" && !elevation)
    return (
      <Text size="xs" c="dimmed">
        No altitude recorded on the shown tracks.
      </Text>
    );
  if (by === "speed")
    return (
      <Stack gap={2}>
        {/* One block per band, equal widths; hover a block for its range. */}
        <Group gap={0} wrap="nowrap" h={10}>
          {SPEED_BANDS.map(([, c], i) => (
            <Tooltip key={i} label={speedBandLabel(i)} withinPortal>
              <Box h={10} style={{ flex: 1, background: c }} />
            </Tooltip>
          ))}
        </Group>
        <Box pos="relative" h={16}>
          {[0, 20, 50, 80, 120, 200].map((v) => {
            const i = SPEED_BANDS.findIndex(([from]) => from === v);
            const f = i / SPEED_BANDS.length;
            return (
              <Text
                key={v}
                size="xs"
                c="dimmed"
                pos="absolute"
                left={`${f * 100}%`}
                style={{ transform: v === 200 ? "translateX(-40%)" : undefined }}>
                {v === SPEED_CAP_KMH ? `${v}+` : v}
              </Text>
            );
          })}
        </Box>
        <Text size="xs" c="dimmed" ta="center">
          km/h in 10 km/h steps; magenta and purple are over 120 (reported, or implied between fixes). Grey: no speed.
        </Text>
      </Stack>
    );
  // Elevation: a smooth ramp over the view's range.
  const ticks: [number, string][] = [0, 0.5, 1].map((f) => [
    f,
    `${Math.round(elevation![0] + f * (elevation![1] - elevation![0]))}`,
  ]);
  return (
    <Stack gap={2}>
      <Box h={8} style={{ borderRadius: 4, background: `linear-gradient(to right, ${ELEVATION_COLORS.join(", ")})` }} />
      <Box pos="relative" h={16}>
        {ticks.map(([f, l]) => (
          <Text
            key={l}
            size="xs"
            c="dimmed"
            pos="absolute"
            left={`${f * 100}%`}
            style={{ transform: `translateX(${f === 0 ? "0" : f === 1 ? "-100%" : "-50%"})` }}>
            {l}
          </Text>
        ))}
      </Box>
      <Text size="xs" c="dimmed" ta="center">
        metres (GPS altitude, middle 90% of the view). Grey: no altitude recorded.
      </Text>
    </Stack>
  );
}
