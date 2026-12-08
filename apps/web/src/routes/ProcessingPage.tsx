// Processing editor (docs/09-processing.md#processing-editor-web-track-detail--processing): tune a
// track's cleaning against a real day, with the pipeline re-running in the browser on every change.
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Code,
  Group,
  Loader,
  Paper,
  ScrollArea,
  SegmentedControl,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import { useLocalStorage } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  makeFixture,
  type Override,
  type RawPoint,
  type ResolvedConfig,
  resolveConfig,
  runPipeline,
  type Segment,
  toStored,
} from "@outside/pipeline";
import { addDays, dayKey, dayRange, type RawPointOut, type SegmentOut, type TrackVersion } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { api, errorMessage, notifyError } from "../api";
import { useUser } from "../auth";
import { formatCount, formatDateTime, formatTime } from "../format";
import { PageLoader } from "../layout/PageLoader";
import { useMapTheme } from "../map/mapTheme";
import { ProcessingCharts } from "../processing/Charts";
import { countKinds, KIND_INFO, kindByTs, type PointKind } from "../processing/flags";
import { ProcessingMap } from "../processing/ProcessingMap";
import { StagePanel } from "../processing/StagePanel";
import { usePipeline } from "../processing/usePipeline";

const toRaw = (p: RawPointOut): RawPoint => ({
  ts: p.ts,
  lat: p.lat,
  lon: p.lon,
  acc: p.acc,
  alt: p.alt,
  spd: p.spd,
  brg: p.brg,
  src: p.src,
  act: p.act,
  actConf: p.actConf,
  receivedAt: p.receivedAt,
});

/** Context loaded on each side of the shown days, so the preview sees what the server's runs see. */
const CONTEXT_MS = 6 * 3_600_000;

const duration = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const km = (m: number | null) => (m === null ? "" : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

export function ProcessingPage() {
  const { id = "" } = useParams();
  const user = useUser();
  const tz = user.timezone;
  const queryClient = useQueryClient();
  const theme = useMapTheme();

  const track = useQuery({ queryKey: ["track", id], queryFn: () => api.tracks.get(id) });
  const processing = useQuery({ queryKey: ["processing", id], queryFn: () => api.tracks.processing(id) });
  const versions = useQuery({
    queryKey: ["versions", id],
    queryFn: () => api.tracks.versions(id),
    refetchInterval: (q) => (q.state.data?.items.some((v) => v.status === "building") ? 3000 : false),
  });
  const overrides = useQuery({ queryKey: ["overrides", id], queryFn: () => api.tracks.overrides(id) });
  const activeId = versions.data?.items.find((v) => v.active)?.id ?? null;

  // `?day=YYYY-MM-DD` opens a given day; otherwise the track's last day.
  const [params] = useSearchParams();
  const [day, setDay] = useState<string | null>(() => {
    const d = params.get("day");
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  });
  // The span is kept between visits and when stepping or jumping, so a 3-day view stays 3 days.
  const [span, setSpan] = useLocalStorage<string>({ key: "outside.processing.span", defaultValue: "1" });
  const spanDays = Number(span);
  useEffect(() => {
    if (day === null && track.data) setDay(dayKey(track.data.lastTs ?? Date.now(), tz));
  }, [day, track.data, tz]);
  /** Jump to the previous/next day with data on this track, keeping the span. */
  async function jump(dir: "prev" | "next") {
    if (!range) return;
    try {
      const r =
        dir === "prev"
          ? await api.days({ tracks: [id], to: range.from, order: "desc", limit: 1 })
          : await api.days({ tracks: [id], from: range.to, limit: 1 });
      const found = r.items[0]?.day;
      // Going back, the found day ends the span; going forward, it starts it.
      if (found) setDay(dir === "prev" ? addDays(found, -(spanDays - 1)) : found);
      else notifications.show({ message: `No data ${dir === "prev" ? "before" : "after"} this range.` });
    } catch (err) {
      notifyError(err);
    }
  }

  const range = useMemo(
    () => (day ? { from: dayRange(day, tz).from, to: dayRange(addDays(day, Number(span) - 1), tz).to } : null),
    [day, span, tz],
  );

  const raw = useQuery({
    queryKey: ["raw-detail", id, range?.from, range?.to, activeId],
    queryFn: () => api.rawPoints({ track: id, from: range!.from - CONTEXT_MS, to: range!.to + CONTEXT_MS }),
    enabled: range !== null,
  });
  const active = useQuery({
    queryKey: ["points-active", id, range?.from, range?.to, activeId],
    queryFn: () => api.points({ track: id, from: range!.from, to: range!.to }),
    enabled: range !== null,
  });
  const activeSegs = useQuery({
    queryKey: ["segments-active", id, range?.from, range?.to, activeId],
    queryFn: () => api.segments({ track: id, from: range!.from, to: range!.to, source: "pipeline" }),
    enabled: range !== null,
  });

  // The config being edited (starts as the track's saved config).
  const [config, setConfig] = useState<ResolvedConfig | null>(null);
  useEffect(() => {
    if (processing.data && config === null) setConfig(resolveConfig(processing.data.config));
  }, [processing.data, config]);
  const dirty =
    config !== null &&
    processing.data !== undefined &&
    JSON.stringify(toStored(config)) !== JSON.stringify(toStored(resolveConfig(processing.data.config)));

  // The pipeline gets the context too; everything shown and counted is inside the chosen days.
  const rawPoints = useMemo(() => raw.data?.points.map(toRaw) ?? null, [raw.data]);
  const inWindow = useMemo(() => (ts: number) => range !== null && ts >= range.from && ts < range.to, [range]);
  const shownRaw = useMemo(() => raw.data?.points.filter((p) => inWindow(p.ts)) ?? [], [raw.data, inWindow]);
  const activeFlags = useMemo(() => raw.data?.flags.filter((f) => inWindow(f.ts)) ?? [], [raw.data, inWindow]);
  const overrideList = useMemo<Override[]>(
    () => overrides.data?.items.map((o) => ({ fromTs: o.fromTs, toTs: o.toTs, action: o.action })) ?? [],
    [overrides.data],
  );
  const preview = usePipeline(rawPoints, config, overrideList);

  const shown = useMemo(() => {
    const r = preview.result;
    if (!r || !range) return null;
    return {
      processed: r.processed.filter((p) => inWindow(p.ts)),
      flags: r.flags.filter((f) => inWindow(f.ts)),
      segments: r.segments.filter((s) => s.endTs >= range.from && s.startTs < range.to),
    };
  }, [preview.result, range, inWindow]);
  const previewKinds = useMemo(() => {
    if (!shown) return new Map<number, PointKind>();
    return kindByTs(shown.flags, new Set(shown.processed.filter((p) => p.state === "stationary").map((p) => p.ts)));
  }, [shown]);
  const activeKinds = useMemo(() => {
    if (!active.data || active.data.raw) return null;
    const stationary = new Set(active.data.points.filter((p) => p.state === "stationary").map((p) => p.ts));
    return kindByTs(activeFlags, stationary);
  }, [activeFlags, active.data]);

  const [hoverTs, setHoverTs] = useState<number | null>(null);
  const [pickedTs, setPickedTs] = useState<number | null>(null);
  const [selection, setSelection] = useState<[number, number] | null>(null);
  const [tab, setTab] = useState<string | null>("diff");

  const save = useMutation({
    mutationFn: () => api.tracks.setProcessing(id, toStored(config!)),
    onSuccess: () => {
      notifications.show({ message: "Saved. The track is being re-processed with this config." });
      void queryClient.invalidateQueries({ queryKey: ["processing", id] });
      void queryClient.invalidateQueries({ queryKey: ["versions", id] });
    },
    onError: (e) => notifyError(e, "Couldn't save"),
  });

  // A bad link or a track you can't read: say so rather than load forever.
  const failed = track.error ?? processing.error;
  if (failed) {
    return (
      <Alert color="red" title="Couldn't open this track's processing">
        {errorMessage(failed)}{" "}
        <Anchor component={Link} to="/tracks">
          Back to Tracks
        </Anchor>
      </Alert>
    );
  }
  if (!track.data || !config || !day || !range) return <PageLoader />;

  const exportFixture = () => {
    if (!rawPoints) return;
    const name = `${track.data!.name} ${day}${span !== "1" ? ` +${Number(span) - 1}` : ""}`;
    const inWindow = overrideList.filter((o) => o.toTs >= range.from && o.fromTs < range.to);
    const fx = makeFixture(name, rawPoints, inWindow, toStored(config), runPipeline, config);
    const blob = new Blob([JSON.stringify(fx, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${day}-${track.data!.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <Stack gap="sm">
      <Group justify="space-between" align="end">
        <Stack gap={0}>
          <Text size="sm" c="dimmed">
            <Link to="/tracks">Tracks</Link> / {track.data.name}
          </Text>
          <Title order={2}>Processing</Title>
        </Stack>
        <Group align="end" gap="xs">
          <Tooltip label="Previous day with data">
            <ActionIcon
              variant="default"
              size="lg"
              onClick={() => void jump("prev")}
              aria-label="Previous day with data">
              «
            </ActionIcon>
          </Tooltip>
          <Tooltip label={spanDays === 1 ? "Previous day" : `Previous ${spanDays} days`}>
            <ActionIcon
              variant="default"
              size="lg"
              onClick={() => setDay(addDays(day, -spanDays))}
              aria-label="Previous">
              ‹
            </ActionIcon>
          </Tooltip>
          <DatePickerInput label="Day" value={day} onChange={(v) => v && setDay(v)} w={150} />
          <Tooltip label={spanDays === 1 ? "Next day" : `Next ${spanDays} days`}>
            <ActionIcon variant="default" size="lg" onClick={() => setDay(addDays(day, spanDays))} aria-label="Next">
              ›
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Next day with data">
            <ActionIcon variant="default" size="lg" onClick={() => void jump("next")} aria-label="Next day with data">
              »
            </ActionIcon>
          </Tooltip>
          <SegmentedControl
            value={span}
            onChange={setSpan}
            data={[
              { value: "1", label: "1 day" },
              { value: "2", label: "2 days" },
              { value: "3", label: "3 days" },
            ]}
          />
        </Group>
      </Group>

      <Group align="stretch" gap="sm" wrap="nowrap">
        <Box w={300} style={{ flexShrink: 0 }}>
          <ScrollArea h="calc(100dvh - 190px)" offsetScrollbars>
            <Stack gap="sm">
              <Group grow>
                <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                  Save
                </Button>
                <Button
                  variant="default"
                  disabled={!dirty}
                  onClick={() => setConfig(resolveConfig(processing.data!.config))}>
                  Reset
                </Button>
              </Group>
              <StagePanel config={config} onChange={setConfig} />
              <Versions trackId={id} versions={versions.data?.items ?? []} tz={tz} />
            </Stack>
          </ScrollArea>
        </Box>

        <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
          <Group gap="xs">
            <Text size="sm">
              {raw.data ? `${formatCount(shownRaw.length)} raw points` : "Loading…"}
              {shown && ` · preview keeps ${formatCount(shown.processed.length)}`}
              {preview.ms !== null && ` · ${preview.ms} ms`}
            </Text>
            {preview.running && <Loader size="xs" />}
            {preview.error && <Badge color="red">{preview.error}</Badge>}
            {active.data?.raw && (
              <Badge color="gray" variant="light">
                no processed version yet
              </Badge>
            )}
          </Group>
          <Paper withBorder h="45vh" style={{ overflow: "hidden" }}>
            <ProcessingMap
              theme={theme}
              color={track.data.color}
              raw={shownRaw}
              kinds={previewKinds}
              preview={shown?.processed ?? []}
              stays={shown?.segments.filter((s) => s.kind === "stay") ?? []}
              active={active.data && !active.data.raw ? active.data.points : []}
              highlightTs={pickedTs ?? hoverTs}
              fitKey={`${day}-${span}`}
              onPick={(ts) => {
                setPickedTs(ts);
                setTab("inspector");
              }}
            />
          </Paper>
          <Legend />
          {shownRaw.length > 0 && (
            <ProcessingCharts
              points={shownRaw}
              kinds={previewKinds}
              tz={tz}
              focusTs={pickedTs}
              onHover={setHoverTs}
              onSelect={setSelection}
            />
          )}
          <SelectionBar trackId={id} selection={selection} tz={tz} onDone={() => setSelection(null)} />

          <Tabs value={tab} onChange={setTab}>
            <Tabs.List>
              <Tabs.Tab value="diff">Diff</Tabs.Tab>
              <Tabs.Tab value="segments">Stays & moves</Tabs.Tab>
              <Tabs.Tab value="inspector">Point</Tabs.Tab>
              <Tabs.Tab value="overrides">Overrides ({overrides.data?.items.length ?? 0})</Tabs.Tab>
              <Tabs.Tab value="fixture">Fixture</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="diff" pt="xs">
              <DiffTable total={shownRaw.length} preview={previewKinds} active={activeKinds} />
            </Tabs.Panel>
            <Tabs.Panel value="segments" pt="xs">
              <SegmentsDiff preview={shown?.segments ?? []} active={activeSegs.data?.items ?? []} tz={tz} />
            </Tabs.Panel>
            <Tabs.Panel value="inspector" pt="xs">
              <Inspector
                ts={pickedTs ?? hoverTs}
                raw={shownRaw}
                previewFlags={shown?.flags ?? []}
                activeFlags={activeFlags}
                tz={tz}
              />
            </Tabs.Panel>
            <Tabs.Panel value="overrides" pt="xs">
              <OverridesList trackId={id} items={overrides.data?.items ?? []} tz={tz} />
            </Tabs.Panel>
            <Tabs.Panel value="fixture" pt="xs">
              <Stack gap="xs" maw={640}>
                <Text size="sm">
                  Download this range (with 6 h of context each side) as a regression fixture for{" "}
                  <Code>packages/pipeline/test/fixtures/</Code>. It records the raw points, this config and what the
                  preview produces now. Positions are moved to a neutral origin and times to 1 January 2020, so the file
                  holds no real places or dates. Distances, speeds and shapes are unchanged.
                </Text>
                <Group>
                  <Button variant="default" disabled={!rawPoints?.length} onClick={exportFixture}>
                    Export fixture
                  </Button>
                </Group>
              </Stack>
            </Tabs.Panel>
          </Tabs>
        </Stack>
      </Group>
    </Stack>
  );
}

function Legend() {
  const shown: PointKind[] = [
    "kept",
    "stationary",
    "gap_jump",
    "low_accuracy",
    "spike",
    "impossible_speed",
    "override_excluded",
  ];
  return (
    <Group gap="md">
      {shown.map((k) => (
        <Group key={k} gap={4}>
          <Box w={10} h={10} style={{ borderRadius: 5, background: KIND_INFO[k].color }} />
          <Text size="xs">{KIND_INFO[k].label}</Text>
        </Group>
      ))}
      <Text size="xs" c="dimmed">
        Solid line: preview · dashed: active version
      </Text>
    </Group>
  );
}

function DiffTable({
  total,
  preview,
  active,
}: {
  total: number;
  preview: Map<number, PointKind>;
  active: Map<number, PointKind> | null;
}) {
  const p = countKinds(preview, total);
  const a = active ? countKinds(active, total) : null;
  const kinds = (Object.keys(KIND_INFO) as PointKind[]).filter(
    (k) => k !== "smoothed" && ((p[k] ?? 0) > 0 || (a?.[k] ?? 0) > 0),
  );
  return (
    <Table withTableBorder w="auto" miw={420}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Points</Table.Th>
          <Table.Th ta="right">Preview</Table.Th>
          <Table.Th ta="right">Active</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {kinds.map((k) => {
          const pv = p[k] ?? 0;
          const av = a?.[k] ?? 0;
          return (
            <Table.Tr key={k}>
              <Table.Td>
                <Group gap={6}>
                  <Box w={10} h={10} style={{ borderRadius: 5, background: KIND_INFO[k].color }} />
                  {KIND_INFO[k].label}
                </Group>
              </Table.Td>
              <Table.Td ta="right" fw={a && pv !== av ? 700 : 400}>
                {formatCount(pv)}
              </Table.Td>
              <Table.Td ta="right">{a ? formatCount(av) : "–"}</Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}

function SegmentsDiff({ preview, active, tz }: { preview: Segment[]; active: SegmentOut[]; tz: string }) {
  const row = (s: { kind: string; startTs: number; endTs: number; mode: string | null; distanceM: number | null }) => (
    <Table.Tr key={`${s.kind}-${s.startTs}`}>
      <Table.Td>
        <Badge size="sm" variant="light" color={s.kind === "stay" ? "gray" : "blue"}>
          {s.kind === "stay" ? "stay" : (s.mode ?? "move")}
        </Badge>
      </Table.Td>
      <Table.Td>
        {formatTime(s.startTs, tz)}–{formatTime(s.endTs, tz)}
      </Table.Td>
      <Table.Td>{duration(s.endTs - s.startTs)}</Table.Td>
      <Table.Td ta="right">{s.kind === "move" ? km(s.distanceM) : ""}</Table.Td>
    </Table.Tr>
  );
  return (
    <Group align="start" grow>
      {[
        { title: `Preview (${preview.length})`, items: preview },
        { title: `Active (${active.length})`, items: active },
      ].map((col) => (
        <Stack key={col.title} gap={4}>
          <Text fw={600} size="sm">
            {col.title}
          </Text>
          <ScrollArea h={260}>
            <Table verticalSpacing={2} fz="xs">
              <Table.Tbody>{col.items.map(row)}</Table.Tbody>
            </Table>
          </ScrollArea>
        </Stack>
      ))}
    </Group>
  );
}

function Inspector({
  ts,
  raw,
  previewFlags,
  activeFlags,
  tz,
}: {
  ts: number | null;
  raw: RawPointOut[];
  previewFlags: { ts: number; stage: string; flag: string; detail?: unknown }[];
  activeFlags: { ts: number; stage: string; flag: string; detail: unknown }[];
  tz: string;
}) {
  const p = ts === null ? undefined : raw.find((x) => x.ts === ts);
  if (!p)
    return (
      <Text size="sm" c="dimmed">
        Click a point on the map, or hover the charts.
      </Text>
    );
  const fields: [string, unknown][] = [
    ["time", `${formatDateTime(p.ts, tz)} (${formatTime(p.ts, tz)})`],
    ["lat, lon", `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`],
    ["accuracy", p.acc],
    ["altitude", p.alt],
    ["speed", p.spd],
    ["bearing", p.brg],
    ["source", p.src],
    ["battery", p.batt],
    ["activity", p.act ? `${p.act}${p.actConf !== null ? ` (${p.actConf}%)` : ""}` : null],
    ["received", formatDateTime(p.receivedAt, tz)],
  ];
  const flagRows = (list: { ts: number; stage: string; flag: string; detail?: unknown }[], label: string) => {
    const mine = list.filter((f) => f.ts === p.ts);
    return (
      <Stack gap={2}>
        <Text size="xs" fw={600}>
          {label}
        </Text>
        {mine.length === 0 ? (
          <Text size="xs" c="dimmed">
            no flags
          </Text>
        ) : (
          mine.map((f) => (
            <Text key={`${f.stage}-${f.flag}`} size="xs">
              <Badge size="xs" color={KIND_INFO[f.flag as PointKind]?.color ?? "gray"} mr={6}>
                {f.flag}
              </Badge>
              {f.stage} {f.detail ? <Code>{JSON.stringify(f.detail)}</Code> : null}
            </Text>
          ))
        )}
      </Stack>
    );
  };
  return (
    <Group align="start" gap="xl">
      <Table verticalSpacing={2} fz="xs" w="auto">
        <Table.Tbody>
          {fields.map(([k, v]) => (
            <Table.Tr key={k}>
              <Table.Td c="dimmed">{k}</Table.Td>
              <Table.Td>{v === null || v === undefined ? "–" : String(v)}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Stack gap="sm">
        {flagRows(previewFlags, "Preview")}
        {flagRows(activeFlags, "Active version")}
        {p.extra && (
          <Stack gap={2}>
            <Text size="xs" fw={600}>
              extra
            </Text>
            <Code block fz="xs">
              {JSON.stringify(p.extra, null, 1)}
            </Code>
          </Stack>
        )}
      </Stack>
    </Group>
  );
}

function SelectionBar({
  trackId,
  selection,
  tz,
  onDone,
}: {
  trackId: string;
  selection: [number, number] | null;
  tz: string;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const add = useMutation({
    mutationFn: (action: "exclude" | "include") =>
      api.tracks.addOverride(trackId, { fromTs: selection![0], toTs: selection![1], action, note: note || null }),
    onSuccess: () => {
      notifications.show({ message: "Override added. The active version updates on the worker's next tick." });
      void queryClient.invalidateQueries({ queryKey: ["overrides", trackId] });
      setNote("");
      onDone();
    },
    onError: (e) => notifyError(e, "Couldn't add the override"),
  });
  if (!selection) {
    return (
      <Text size="xs" c="dimmed">
        Drag across a chart to select a time range, then exclude it or always include it.
      </Text>
    );
  }
  return (
    <Alert variant="light" p="xs">
      <Group gap="xs">
        <Text size="sm">
          {formatTime(selection[0], tz)}–{formatTime(selection[1], tz)}
        </Text>
        <TextInput
          size="xs"
          placeholder="Note (optional)"
          value={note}
          onChange={(e) => setNote(e.currentTarget.value)}
        />
        <Button size="xs" color="grape" loading={add.isPending} onClick={() => add.mutate("exclude")}>
          Exclude range
        </Button>
        <Button size="xs" variant="default" loading={add.isPending} onClick={() => add.mutate("include")}>
          Always include
        </Button>
        <Button size="xs" variant="subtle" onClick={onDone}>
          Cancel
        </Button>
      </Group>
    </Alert>
  );
}

function OverridesList({
  trackId,
  items,
  tz,
}: {
  trackId: string;
  items: { id: string; fromTs: number; toTs: number; action: string; note: string | null }[];
  tz: string;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (oid: string) => api.tracks.removeOverride(trackId, oid),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["overrides", trackId] }),
    onError: (e) => notifyError(e),
  });
  if (items.length === 0)
    return (
      <Text size="sm" c="dimmed">
        No overrides on this track.
      </Text>
    );
  return (
    <Table verticalSpacing={4} fz="sm" w="auto">
      <Table.Tbody>
        {items.map((o) => (
          <Table.Tr key={o.id}>
            <Table.Td>
              <Badge color={o.action === "exclude" ? "grape" : "gray"} variant="light">
                {o.action}
              </Badge>
            </Table.Td>
            <Table.Td>
              {formatDateTime(o.fromTs, tz)} – {formatTime(o.toTs, tz)}
            </Table.Td>
            <Table.Td c="dimmed">{o.note}</Table.Td>
            <Table.Td>
              <Button size="xs" variant="subtle" color="red" onClick={() => remove.mutate(o.id)}>
                Remove
              </Button>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Versions({ trackId, versions, tz }: { trackId: string; versions: TrackVersion[]; tz: string }) {
  const queryClient = useQueryClient();
  const activate = useMutation({
    mutationFn: (vid: string) => api.tracks.activate(trackId, vid),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["versions", trackId] }),
    onError: (e) => notifyError(e),
  });
  const reprocess = useMutation({
    mutationFn: () => api.tracks.process(trackId),
    onSuccess: () => {
      notifications.show({ message: "Queued a full re-run." });
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["versions", trackId] }), 1500);
    },
    onError: (e) => notifyError(e),
  });
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" mb={4}>
        <Text fw={600} size="sm">
          Versions
        </Text>
        <Button size="compact-xs" variant="subtle" loading={reprocess.isPending} onClick={() => reprocess.mutate()}>
          Re-run now
        </Button>
      </Group>
      <Stack gap={4}>
        {versions.map((v) => (
          <Group key={v.id} justify="space-between" wrap="nowrap" gap={4}>
            <Stack gap={0}>
              <Text size="xs">
                {formatDateTime(v.createdAt, tz)} · rev {v.processingRev}
              </Text>
              <Text size="xs" c="dimmed">
                {v.pipelineVersion === "raw" ? "raw placeholder" : `pipeline ${v.pipelineVersion}`}
                {typeof v.stats?.ms === "number" ? ` · ${Math.round(v.stats.ms / 1000)} s` : ""}
              </Text>
            </Stack>
            {v.active ? (
              <Badge size="sm">active</Badge>
            ) : v.status === "building" ? (
              <Tooltip label="Processing…">
                <Loader size="xs" />
              </Tooltip>
            ) : v.status === "failed" ? (
              <Badge size="sm" color="red">
                failed
              </Badge>
            ) : (
              <Button size="compact-xs" variant="default" onClick={() => activate.mutate(v.id)}>
                Activate
              </Button>
            )}
          </Group>
        ))}
      </Stack>
    </Paper>
  );
}

export default ProcessingPage;
