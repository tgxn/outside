// The main map (docs/adr/0018-tracks-and-collections.md). Two kinds of content: tracks (recorded over
// time, with their visits & trips) and collections (places, notes, lines and areas you keep). What's on
// is this browser's choice: your own tracks on and shared ones off by default, plus the collections you
// add. Panels dock to the screen's edges; the timeline bar runs along the bottom when tracks are shown.
import { Box, Button, Divider, Group, Loader, Paper, SegmentedControl, Stack, Tabs, Text } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { type Collection, dayKey, dayRange, type Track } from "@outside/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, notifyError, qk } from "../api";
import { useUser } from "../auth";
import { formatCount } from "../format";
import { PanelRow, PanelSection, SidePanel } from "../layout/SidePanel";
import { ColorLegend } from "../map/ColorLegend";
import { type Viewport, viewportTest } from "../map/geo";
import { CollectionRows } from "../map/CollectionRows";
import { useMapTheme } from "../map/mapTheme";
import { MapView } from "../map/MapView";
import { asCollection, featureBounds, type Overlay } from "../map/overlays";
import { StyleModal, type StyleTarget } from "../map/StyleModal";
import { dayKeyOf, dayNum, rangeAround, rangeUnit, Timeline, type DayRangeSel } from "../map/Timeline";
import { type ColorBy, elevationDomain, lineAltitudes } from "../map/trackColor";
import { TrackRows } from "../map/TrackRows";
import { collectionColor, POINTS_MAX_DAYS, useMapContent } from "../map/useMapContent";
import { VisitList } from "../map/VisitList";
import { CollectionModal, myPlacesOf, NoteModal, PlaceModal, useCollections } from "../places/common";
import { CollectionPicker } from "../places/CollectionPicker";
import { ItemActions } from "../places/ItemActions";
import { type ListPlace, PlacesList, type ShownList } from "../places/PlacesList";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Lists of favourites are on the map until you choose otherwise. */
const STARRED_RE = /^(saved places|starred|favou?rites?)/i;

function legacyVis(): Record<string, boolean> | null {
  try {
    const v = JSON.parse(localStorage.getItem("outside.map.customMaps") ?? "null") as unknown;
    return v && typeof v === "object" ? (v as Record<string, boolean>) : null;
  } catch {
    return null;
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
  // Tracks: your own are on unless you turn them off, shared ones off unless you turn them on.
  const [trackVis, setTrackVis] = useLocalStorage<Record<string, boolean>>({
    key: "outside.map.timelines",
    defaultValue: {},
  });
  // Collections added to the panel (true: shown). Null until you change anything. (Briefly stored as
  // `outside.map.customMaps`, before custom maps were called collections.)
  const [customVis, setCustomVis] = useLocalStorage<Record<string, boolean> | null>({
    key: "outside.map.collections",
    defaultValue: legacyVis(),
  });
  const [colorBy, setColorBy] = useLocalStorage<ColorBy>({ key: "outside.map.colorBy", defaultValue: "track" });
  const [showVisits, setShowVisits] = useLocalStorage<boolean>({ key: "outside.map.visits", defaultValue: true });
  const [rightTab, setRightTab] = useLocalStorage<string>({ key: "outside.map.rightTab", defaultValue: "places" });
  const [focus, setFocus] = useState<{ key: number; bounds: [number, number, number, number] } | null>(null);
  const [addAt, setAddAt] = useState<{ at: { lat: number; lon: number }; what: "place" | "note" } | null>(null);
  const [styling, setStyling] = useState<StyleTarget | null>(null);
  const [editing, setEditing] = useState<Collection | null>(null);

  const tracks = useQuery({ queryKey: qk.tracks, queryFn: () => api.tracks.list() });
  const live = useQuery({ queryKey: qk.live, queryFn: () => api.live.current() });
  const maps = useCollections();

  const sel = useMemo(
    () => ({
      fromDay: dayKeyOf(selection.from),
      toDay: dayKeyOf(selection.to),
      days: selection.to - selection.from + 1,
    }),
    [selection.from, selection.to],
  );
  const allTracks = tracks.data?.items ?? [];
  const trackOn = (t: Track) => trackVis[t.id] ?? t.ownerId === user.id;
  const timelineTracks = allTracks.filter(trackOn);

  // Collections: what you've added (by default My places and your starred lists), in folder order.
  const allMaps = useMemo(() => maps.data?.collections ?? [], [maps.data]);
  const vis = useMemo<Record<string, boolean>>(() => {
    if (customVis) return customVis;
    const defaults = allMaps.filter((m) => m.system === "my-places" || STARRED_RE.test(m.name));
    return Object.fromEntries(defaults.map((m) => [m.id, true]));
  }, [customVis, allMaps]);
  const added = allMaps.filter((m) => m.id in vis);
  const shownMaps = added.filter((m) => vis[m.id]);
  const setVis = (next: Record<string, boolean>) => setCustomVis(next);
  /** Add (and show) collections, or take them off; `only` shows just these. */
  const showMaps = (ids: string[], on: boolean, only = false) => {
    const next = only ? Object.fromEntries(Object.keys(vis).map((k) => [k, false])) : { ...vis };
    for (const id of ids) next[id] = on;
    setVis(next);
    if (on) setRightTab("places");
  };

  const content = useMapContent(shownMaps, timelineTracks, showVisits, colorBy, sel, tz);
  const colorOf = (m: Collection) => collectionColor(m, Math.max(0, shownMaps.indexOf(m)));

  /** Fly to everything in a collection (loading it first if it isn't on). */
  async function zoomTo(m: Collection) {
    try {
      const data = await queryClient.fetchQuery({
        queryKey: qk.collection(m.id),
        queryFn: () => api.collections.geojson(m.id),
        staleTime: 60_000,
      });
      const b = featureBounds([asCollection(data)]);
      if (b) setFocus({ key: Date.now(), bounds: b });
      else notifications.show({ message: `“${m.name}” has nothing to show yet` });
    } catch (err) {
      notifyError(err);
    }
  }

  // ?collections=<id,…> (Show on map, from the collections page): add and show those, and fit to them.
  const mapsParam = params.get("collections");
  const [fitMaps, setFitMaps] = useState<string[] | null>(null);
  useEffect(() => {
    if (!mapsParam || !maps.data) return;
    const ids = mapsParam.split(",").filter((id) => allMaps.some((m) => m.id === id));
    setParams(
      (p) => {
        p.delete("collections");
        return p;
      },
      { replace: true },
    );
    if (ids.length) {
      showMaps(ids, true);
      setFitMaps(ids);
    }
  }, [mapsParam, maps.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!fitMaps) return;
    const loaded = content.collections.filter((c) => fitMaps.includes(c.map.id));
    if (loaded.length < fitMaps.length || loaded.some((c) => !c.data)) return;
    setFitMaps(null);
    const b = featureBounds(loaded.map((c) => asCollection(c.data!)));
    if (b) setFocus({ key: Date.now(), bounds: b });
  }, [fitMaps, content.collections]);

  // ?place=<id> / ?note=<id> (Show on map, from the collections page): draw it on top and fly to it.
  const placeParam = params.get("place");
  const noteParam = params.get("note");
  const single = placeParam ? { place: placeParam } : noteParam ? { note: noteParam } : null;
  const shownItem = useQuery({
    queryKey: qk.places(single ?? {}),
    queryFn: () => api.places.geojson(single!),
    enabled: single !== null,
  });
  const singleOverlay: Overlay | null =
    single && shownItem.data
      ? {
          id: `shown-${placeParam ?? noteParam}`,
          kind: "custom",
          color: "#e8590c",
          size: 1.3,
          data: asCollection(shownItem.data),
        }
      : null;
  const flownTo = useRef<string | null>(null);
  useEffect(() => {
    // After the map's own fit to the day's data, so that doesn't pull the view away again.
    const key = placeParam ?? noteParam;
    const g = shownItem.data?.features[0]?.geometry;
    if (!key || flownTo.current === key || content.loading || g?.type !== "Point") return;
    const [lon, lat] = g.coordinates as [number, number];
    flownTo.current = key;
    setFocus({ key: Date.now(), bounds: [lon - 0.004, lat - 0.004, lon + 0.004, lat + 0.004] });
  }, [placeParam, noteParam, shownItem.data, content.loading]);

  // The right panel lists the places and notes of the collections that are on, where the map is looking.
  const sidebarLists: ShownList[] = content.collections.map((c) => ({
    id: c.map.id,
    name: c.map.name,
    color: c.color,
    icon: c.map.icon,
  }));
  const listPlaces = useMemo(() => {
    const byId = new Map<string, ListPlace>();
    content.collections.forEach((c, i) => {
      const list = sidebarLists[i]!;
      for (const f of c.data?.features ?? []) {
        const k = f.properties.kind;
        if ((k !== "place" && k !== "note") || f.geometry.type !== "Point" || typeof f.properties.id !== "string")
          continue;
        const [lon, lat] = f.geometry.coordinates as [number, number];
        const cur = byId.get(f.properties.id) ?? { id: f.properties.id, lon, lat, props: f.properties, lists: [] };
        if (!cur.lists.some((l) => l.id === list.id)) cur.lists.push(list);
        byId.set(cur.id, cur);
      }
    });
    return [...byId.values()];
  }, [content.collections]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only those on screen are listed (all of them until the map has loaded).
  const [view, setView] = useState<Viewport | null>(null);
  const viewPlaces = useMemo(() => {
    if (!view) return listPlaces;
    const onScreen = viewportTest(view);
    return listPlaces.filter((p) => onScreen(p.lon, p.lat));
  }, [listPlaces, view]);
  const listsLoading = content.collections.some((c) => !c.data);
  const [openPlace, setOpenPlace] = useState<{
    key: number;
    lon: number;
    lat: number;
    props: Record<string, unknown>;
  } | null>(null);
  const pickPlace = (pl: ListPlace) => {
    setFocus({ key: Date.now(), bounds: [pl.lon - 0.003, pl.lat - 0.003, pl.lon + 0.003, pl.lat + 0.003] });
    setOpenPlace({ key: Date.now(), lon: pl.lon, lat: pl.lat, props: pl.props });
  };

  const counts = new Map(
    content.data.length > 0
      ? content.data.map((d) => [d.track.id, d.points.length])
      : content.lines.map((l) => [l.track.id, l.data.features.length]),
  );
  const liveItems = (live.data?.items ?? []).filter((p) => content.trackIds.includes(p.trackId));
  const elevation =
    colorBy === "elevation"
      ? elevationDomain(
          content.data.map((d) => d.points),
          lineAltitudes(content.lines.map((l) => l.data)),
        )
      : null;

  // The timeline's histogram: every day with data across the shown tracks' whole history.
  const shown = allTracks.filter((t) => content.trackIds.includes(t.id));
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

  // Looking up the previous/next day with data, before its points start loading.
  const [jumping, setJumping] = useState(false);
  async function jump(dir: "prev" | "next") {
    if (content.trackIds.length === 0) return;
    const r = { from: dayRange(dayKeyOf(selection.from), tz).from, to: dayRange(dayKeyOf(selection.to), tz).to };
    setJumping(true);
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
    } finally {
      setJumping(false);
    }
  }
  const mapLoading = content.loading || jumping;

  const ownOn = allTracks.filter((t) => t.ownerId === user.id && trackOn(t)).length;
  const myPlaces = myPlacesOf(maps.data);

  /** After adding a place or note: say where it went, and make sure that collection is on. */
  function announceAdded(collectionIds: string[], name: string) {
    const where = allMaps.filter((m) => collectionIds.includes(m.id));
    notifications.show({ message: `Added “${name}” to ${where.map((m) => m.name).join(", ") || "My places"}` });
    const hidden = collectionIds.filter((id) => !vis[id]);
    if (hidden.length) showMaps(hidden, true);
    else if (myPlaces && collectionIds.length === 0) showMaps([myPlaces.id], true);
  }

  return (
    <Box h="100%" style={{ display: "flex", flexDirection: "column" }}>
      <Box style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <SidePanel side="left" id="map-left" title="Map">
          <Stack gap="md">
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
              <TrackRows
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
              <PanelRow
                checked={showVisits}
                onToggle={() => setShowVisits(!showVisits)}
                label="Show visits & trips"
                mark={
                  <Text c="dimmed" fz={14} lh={1}>
                    ◎
                  </Text>
                }
                title={
                  <Text size="sm" fw={600}>
                    Visits & trips
                  </Text>
                }
                detail={
                  <Text size="xs" c="dimmed">
                    On the tracks shown, up to a month
                  </Text>
                }
              />
              {content.trackIds.length > 0 && (
                <Text size="xs" c="dimmed" pl={30}>
                  {content.lod
                    ? `Day lines (${content.lod === "hi" ? "full" : content.lod === "mid" ? "medium" : "overview"} detail), cleaned by processing.`
                    : `Processed points (up to ${POINTS_MAX_DAYS} days at full detail). Tune the cleaning under Tracks → Processing.`}
                </Text>
              )}
            </PanelSection>

            <Divider />

            <PanelSection
              id="collections"
              title="Collections"
              summary={`${shownMaps.length} on`}
              extra={
                <Button size="compact-xs" variant="subtle" component={Link} to="/collections">
                  Manage
                </Button>
              }>
              <CollectionPicker
                tags={allMaps}
                value={shownMaps.map((m) => m.id)}
                onChange={(ids) => {
                  // The picker says what's shown; anything it turned off stays in the panel, unticked.
                  const next: Record<string, boolean> = Object.fromEntries(Object.keys(vis).map((k) => [k, false]));
                  for (const id of ids) next[id] = true;
                  setVis(next);
                  const addedNow = ids.filter((id) => !vis[id]);
                  if (addedNow.length) {
                    setRightTab("places");
                    setFitMaps(addedNow);
                  }
                }}
              />
              <CollectionRows
                maps={added}
                isOn={(id) => vis[id] === true}
                colorOf={colorOf}
                onToggle={(ids, on) => showMaps(ids, on)}
                onOnly={(id) => showMaps([id], true, true)}
                onZoom={(m) => void zoomTo(m)}
                onStyle={(m) => setStyling({ kind: "map", map: m, color: colorOf(m) })}
                onEdit={setEditing}
                onRemove={(id) => {
                  const next = { ...vis };
                  delete next[id];
                  setVis(next);
                }}
              />
            </PanelSection>
          </Stack>
        </SidePanel>

        <Box pos="relative" style={{ flex: 1, minWidth: 0 }}>
          <MapView
            theme={theme}
            data={content.data}
            lines={content.lines}
            overlays={singleOverlay ? [...content.overlays, singleOverlay] : content.overlays}
            open={openPlace}
            live={liveItems}
            timezone={tz}
            focus={focus}
            colorBy={colorBy}
            elevation={elevation}
            itemActions={({ props, lon, lat, close }) => (
              <ItemActions props={props} lon={lon} lat={lat} onDone={close} />
            )}
            onAddHere={(at, what) => setAddAt({ at, what })}
            onViewChange={setView}
            fitKey={`${selection.from}-${selection.to}|${content.trackIds.join(",")}|${shownMaps.map((m) => m.id).join(",")}`}
            // On first open, also wait to learn which day it opens on (today may have nothing to fit to).
            loading={content.loading || tracks.isLoading || (!picked.current && histogram.isLoading)}
          />
          {mapLoading && (
            <Paper
              shadow="sm"
              radius="xl"
              px="sm"
              py={6}
              pos="absolute"
              top={10}
              left="50%"
              style={{ transform: "translateX(-50%)", zIndex: 2, pointerEvents: "none" }}
              role="status">
              <Group gap={8} wrap="nowrap">
                <Loader size={14} />
                <Text size="xs">Loading…</Text>
              </Group>
            </Paper>
          )}
        </Box>

        <SidePanel side="right" id="map-right" title="Details" width={310}>
          <Tabs value={rightTab} onChange={(v) => setRightTab(v ?? "places")} keepMounted={false}>
            <Tabs.List grow mb="sm">
              <Tabs.Tab value="places">
                Places & notes{viewPlaces.length ? ` (${formatCount(viewPlaces.length)})` : ""}
              </Tabs.Tab>
              <Tabs.Tab value="visits">Visits & trips</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="places">
              <PlacesList
                lists={sidebarLists}
                places={viewPlaces}
                total={listPlaces.length}
                loading={listsLoading}
                onPick={pickPlace}
              />
            </Tabs.Panel>
            <Tabs.Panel value="visits">
              {content.trackIds.length === 0 ? (
                <Text size="sm" c="dimmed">
                  Visits & trips come with your tracks: turn one on under Tracks.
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
          loading={mapLoading}
        />
      )}

      {addAt?.what === "place" && (
        <PlaceModal
          at={addAt.at}
          onClose={(p) => {
            setAddAt(null);
            if (p) announceAdded(p.collectionIds, p.name);
          }}
        />
      )}
      {addAt?.what === "note" && (
        <NoteModal
          at={addAt.at}
          onClose={(n) => {
            setAddAt(null);
            if (n) announceAdded(n.collectionIds, n.title ?? "Note");
          }}
        />
      )}
      {editing && <CollectionModal tag={editing} onClose={() => setEditing(null)} />}
      {styling && <StyleModal target={styling} onClose={() => setStyling(null)} />}
    </Box>
  );
}
