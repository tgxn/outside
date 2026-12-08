// Imports (docs/08-importers.md#imports-ui-web-imports): what can be imported, upload or pick from
// the inbox, review the analysis and map sources to tracks, run, and undo.
import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Center,
  Code,
  ColorSwatch,
  Group,
  Loader,
  Modal,
  NumberInput,
  Paper,
  Progress,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { DatePickerInput } from "@mantine/dates";
import {
  ApiError,
  CLIENT_HEADER,
  dayKey,
  dayRange,
  type ImportDto,
  type ImporterInfo,
  type ImportSection,
  type ImportStatus,
  type RunImportRequest,
  type RunSection,
  type SourceTarget,
  type Track,
} from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { api, notifyError, qk } from "../api";
import { useUser } from "../auth";
import { formatAgo, formatCount, formatDateTime } from "../format";
import { sampleColor } from "../map/sampleColor";
import { GroupedSources, initialGrouping, OWN, SKIP, type GroupingState } from "../imports/GroupedSources";
import { toTarget, TargetPicker, type TargetState } from "../imports/targets";

const PreviewMap = lazy(() => import("../map/PreviewMap"));

const ACTIVE: ImportStatus[] = ["uploaded", "analysing", "ready", "running"];
const STATUS_COLOR: Record<ImportStatus, string> = {
  uploaded: "gray",
  analysing: "blue",
  ready: "yellow",
  running: "blue",
  done: "green",
  failed: "red",
  cancelled: "gray",
  undone: "gray",
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

// ---------------------------------------------------------------------------------------------
// Upload

interface PickedFile {
  file: File;
  path: string;
}

function uploadFiles(files: PickedFile[], onProgress: (fraction: number) => void): Promise<ImportDto> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const f of files) form.append("files", f.file, f.path);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", api.imports.uploadUrl());
    xhr.setRequestHeader(CLIENT_HEADER, "web");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as ImportDto);
      const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
      reject(new ApiError(xhr.status, (err?.code as ApiError["code"]) ?? "internal", err?.message ?? xhr.statusText));
    };
    xhr.onerror = () => reject(new Error("Upload failed: network error"));
    xhr.send(form);
  });
}

/** Files from a drop, including folders (walked recursively, keeping relative paths). */
async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const entries = [...dt.items]
    .map((i) => (i.kind === "file" ? i.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => e !== null);
  if (entries.length === 0) return [...dt.files].map((file) => ({ file, path: file.name }));
  const out: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ file, path: prefix + entry.name });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (batch.length === 0) break;
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}

function UploadPanel({ onCreated }: { onCreated: (imp: ImportDto) => void }) {
  const user = useUser();
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  const [inboxPath, setInboxPath] = useState<string | null>(null);
  const isAdmin = user.role === "admin";
  const inbox = useQuery({ queryKey: qk.inbox, queryFn: () => api.imports.inbox(), enabled: isAdmin });

  async function send(files: PickedFile[]) {
    if (files.length === 0) return;
    setProgress(0);
    try {
      onCreated(await uploadFiles(files, setProgress));
    } catch (err) {
      notifyError(err, "Upload failed");
    } finally {
      setProgress(null);
    }
  }

  const fromInbox = useMutation({
    mutationFn: (p: string) => api.imports.fromInbox(p),
    onSuccess: (imp) => {
      setInboxPath(null);
      onCreated(imp);
    },
    onError: (err) => notifyError(err, "Couldn't import from the inbox"),
  });

  const pickFiles = (input: HTMLInputElement | null) =>
    void send(
      [...(input?.files ?? [])].map((file) => ({
        file,
        path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      })),
    ).finally(() => {
      if (input) input.value = "";
    });

  return (
    <Paper withBorder p="md">
      <Stack>
        <Box
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void filesFromDrop(e.dataTransfer).then(send);
          }}
          style={{
            border: `2px dashed var(--mantine-color-${over ? "orange-5" : "default-border"})`,
            borderRadius: 8,
            padding: 28,
            textAlign: "center",
          }}>
          {progress !== null ? (
            <Stack gap="xs">
              <Text>Uploading… {Math.round(progress * 100)}%</Text>
              <Progress value={progress * 100} animated />
            </Stack>
          ) : (
            <Stack gap="xs" align="center">
              <Text fw={600}>Drop files, folders or zips here</Text>
              <Text size="sm" c="dimmed">
                A whole Google Takeout zip is fine: each file inside goes to the importer that understands it.
              </Text>
              <Group>
                <Button variant="light" onClick={() => fileInput.current?.click()}>
                  Choose files
                </Button>
                <Button variant="light" onClick={() => folderInput.current?.click()}>
                  Choose a folder
                </Button>
              </Group>
            </Stack>
          )}
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => pickFiles(e.currentTarget)} />
          <input
            ref={folderInput}
            type="file"
            hidden
            {...{ webkitdirectory: "", directory: "" }}
            onChange={(e) => pickFiles(e.currentTarget)}
          />
        </Box>
        {isAdmin && (
          <Group align="end">
            <Select
              label="Or import from the server's inbox"
              description={<>Files or folders copied into DATA_DIR/inbox on the server (for very large exports)</>}
              placeholder={inbox.data?.items.length ? "Pick a file or folder" : "The inbox is empty"}
              data={(inbox.data?.items ?? []).map((e) => ({
                value: e.path,
                label: e.isDir ? `${e.path}/` : `${e.path} (${formatBytes(e.size)})`,
              }))}
              value={inboxPath}
              onChange={setInboxPath}
              disabled={!inbox.data?.items.length}
              style={{ flex: 1 }}
            />
            <Button
              disabled={!inboxPath}
              loading={fromInbox.isPending}
              onClick={() => inboxPath && fromInbox.mutate(inboxPath)}>
              Import
            </Button>
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

// ---------------------------------------------------------------------------------------------
// What can I import?

function HowTo({ importers }: { importers: ImporterInfo[] }) {
  return (
    <Accordion variant="contained">
      <Accordion.Item value="howto">
        <Accordion.Control>
          <Text fw={600}>What can I import?</Text>
        </Accordion.Control>
        <Accordion.Panel>
          <Table verticalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Format</Table.Th>
                <Table.Th>Where to get it</Table.Th>
                <Table.Th>Which files</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {importers.map((i) => (
                <Table.Tr key={i.id}>
                  <Table.Td valign="top">
                    <Stack gap={4}>
                      <Text fw={600} size="sm">
                        {i.label}
                      </Text>
                      <Group gap={4}>
                        {i.produces.map((p) => (
                          <Badge key={p} size="xs" variant="light">
                            {p}
                          </Badge>
                        ))}
                        {!i.howTo.verified && (
                          <Badge size="xs" color="gray" variant="outline">
                            unverified
                          </Badge>
                        )}
                      </Group>
                    </Stack>
                  </Table.Td>
                  <Table.Td valign="top">
                    <Text size="sm">{i.howTo.source}</Text>
                  </Table.Td>
                  <Table.Td valign="top">
                    <Text size="sm">{i.howTo.files}</Text>
                    {i.howTo.notes?.map((n) => (
                      <Text key={n} size="xs" c="dimmed" mt={4}>
                        {n}
                      </Text>
                    ))}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt="sm">
            “Unverified” formats were built from published descriptions and haven't been checked against a real export
            yet. If one doesn't parse, the import reports why and writes nothing it can't read.
          </Text>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

// ---------------------------------------------------------------------------------------------
// Review a ready import

interface SectionState {
  skip: boolean;
  targets: Record<string, TargetState>;
  /** Present when the importer suggested groups of sources (devices that hand off). */
  grouping?: GroupingState;
  fallback: TargetState;
  options: Record<string, string | number | boolean>;
}

/** A run's target back into the picker's state (null when it can't be shown: a group, a track that's gone). */
function fromTarget(t: SourceTarget, label: string, hasTrack: (id: string) => boolean): TargetState | null {
  if (t.kind === "skip") return { mode: "skip", name: label, trackId: null };
  if (t.kind === "existing") return hasTrack(t.trackId) ? { mode: "existing", name: label, trackId: t.trackId } : null;
  return t.group ? null : { mode: "new", name: t.name, trackId: null };
}

/**
 * The form for one section: the importer's defaults, or what an earlier run of this import chose
 * (an import that was cancelled and is being tried again). Device grouping starts from scratch.
 */
function initialSection(
  section: ImportSection,
  importer: ImporterInfo | undefined,
  prev: RunSection | undefined,
  hasTrack: (id: string) => boolean,
): SectionState {
  const targets: Record<string, TargetState> = {};
  for (const s of section.analysis?.sources ?? []) {
    const was = prev?.mapping[s.key];
    targets[s.key] =
      (was && fromTarget(was, s.label, hasTrack)) ??
      (s.existingTrackId
        ? { mode: "existing", name: s.label, trackId: s.existingTrackId }
        : { mode: "new", name: s.label, trackId: null });
  }
  const options: SectionState["options"] = {};
  for (const o of importer?.options ?? []) if (o.default !== undefined) options[o.key] = o.default;
  return {
    skip: prev?.skip ?? false,
    targets,
    grouping: section.analysis?.groups?.length ? initialGrouping(section.analysis) : undefined,
    // Leftovers that no track was recording are skipped unless you pick a track (ADR 0016).
    fallback: (prev?.defaultTarget && fromTarget(prev.defaultTarget, "", hasTrack)) ?? {
      mode: "skip",
      name: "",
      trackId: null,
    },
    options: { ...options, ...prev?.options },
  };
}

/** The run mapping for one section. Grouped sources share a track per group id (across sections). */
function sectionMapping(section: ImportSection, st: SectionState): Record<string, SourceTarget> {
  const sources = section.analysis?.sources ?? [];
  const typeOf = (key: string) => sources.find((s) => s.key === key)?.suggestedSourceType ?? "import";
  const out: Record<string, SourceTarget> = {};
  for (const s of sources) {
    const assigned = st.grouping?.assign[s.key];
    if (assigned === SKIP) out[s.key] = { kind: "skip" };
    else if (assigned && assigned !== OWN) {
      const t = toTarget(st.grouping!.groupTargets[assigned]!, s.suggestedSourceType);
      out[s.key] = t.kind === "new" ? { ...t, group: assigned } : t;
    } else out[s.key] = toTarget(st.targets[s.key]!, typeOf(s.key));
  }
  return out;
}

function SectionReview({
  section,
  importer,
  state,
  setState,
  tracks,
  tz,
  shared,
}: {
  section: ImportSection;
  importer: ImporterInfo | undefined;
  state: SectionState;
  setState: (s: SectionState) => void;
  tracks: Track[];
  tz: string;
  /** Source keys another section's device grouping already decides. */
  shared: Set<string>;
}) {
  const a = section.analysis;
  const order = a?.sources.map((s) => s.key) ?? [];
  const counts = Object.entries(a?.counts ?? {}).filter(([, n]) => (n ?? 0) > 0);
  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between">
          <div>
            <Text fw={700}>{importer?.label ?? section.importerId}</Text>
            <Text size="xs" c="dimmed">
              {section.files.length === 1 ? section.files[0] : `${section.files.length} files`}
              {counts.length > 0 && ` · ${counts.map(([k, n]) => `${formatCount(n!)} ${k}`).join(" · ")}`}
            </Text>
          </div>
          <Switch
            label="Import this"
            checked={!state.skip}
            onChange={(e) => setState({ ...state, skip: !e.currentTarget.checked })}
            disabled={!a}
          />
        </Group>
        {section.error && (
          <Alert color="red" title="Couldn't read these files">
            {section.error}
          </Alert>
        )}
        {a?.warnings.map((w) => (
          <Alert key={w} color="yellow" p="xs">
            <Text size="sm">{w}</Text>
          </Alert>
        ))}
        {!state.skip && a && (
          <>
            {a.groups?.length && state.grouping ? (
              <GroupedSources
                analysis={a}
                state={state.grouping}
                setState={(g) => setState({ ...state, grouping: g })}
                tracks={tracks}
              />
            ) : null}
            {!a.groups?.length && a.sources.length > 0 && (
              <Table verticalSpacing={6} striped>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Source</Table.Th>
                    <Table.Th ta="right">Records</Table.Th>
                    <Table.Th>From</Table.Th>
                    <Table.Th>To</Table.Th>
                    <Table.Th>Import into</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {a.sources.map((s, i) => (
                    <Table.Tr key={s.key}>
                      <Table.Td>
                        <Group gap={6} wrap="nowrap">
                          <ColorSwatch size={10} color={sampleColor(i)} />
                          <div>
                            <Text size="sm">{s.label}</Text>
                            <Text size="xs" c="dimmed">
                              {s.key}
                            </Text>
                          </div>
                        </Group>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="sm">
                          {formatCount(s.points)}
                          {s.segments ? ` + ${formatCount(s.segments)} visits/trips` : ""}
                          {s.activities ? ` + ${formatCount(s.activities)} activities` : ""}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size="xs">{s.from ? formatDateTime(s.from, tz) : "—"}</Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size="xs">{s.to ? formatDateTime(s.to, tz) : "—"}</Text>
                      </Table.Td>
                      <Table.Td>
                        {shared.has(s.key) ? (
                          <Text size="xs" c="dimmed">
                            Follows the device grouping above
                          </Text>
                        ) : (
                          <TargetPicker
                            value={state.targets[s.key]!}
                            tracks={tracks}
                            onChange={(t) => setState({ ...state, targets: { ...state.targets, [s.key]: t } })}
                          />
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            )}
            {a.needsDefaultTrack && (
              <Group>
                <Text size="sm">Visits and trips without a device, when no track was recording at the time:</Text>
                <TargetPicker
                  allowNew={false}
                  value={state.fallback}
                  tracks={tracks}
                  onChange={(t) => setState({ ...state, fallback: t })}
                />
              </Group>
            )}
            {(importer?.options ?? []).length > 0 && (
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                {importer!.options.map((o) => {
                  const v = state.options[o.key];
                  const set = (val: string | number | boolean) =>
                    setState({ ...state, options: { ...state.options, [o.key]: val } });
                  if (o.type === "boolean")
                    return (
                      <Switch
                        key={o.key}
                        label={o.label}
                        description={o.help}
                        checked={v === true}
                        onChange={(e) => set(e.currentTarget.checked)}
                      />
                    );
                  if (o.type === "enum")
                    return (
                      <Select
                        key={o.key}
                        label={o.label}
                        description={o.help}
                        data={o.values ?? []}
                        value={typeof v === "string" ? v : null}
                        onChange={(x) => x !== null && set(x)}
                        allowDeselect={false}
                      />
                    );
                  if (o.type === "number")
                    return (
                      <NumberInput
                        key={o.key}
                        label={o.label}
                        description={o.help}
                        value={typeof v === "number" ? v : ""}
                        onChange={(x) => typeof x === "number" && set(x)}
                      />
                    );
                  return (
                    <TextInput
                      key={o.key}
                      label={o.label}
                      description={o.help}
                      value={typeof v === "string" ? v : ""}
                      onChange={(e) => set(e.currentTarget.value)}
                    />
                  );
                })}
              </SimpleGrid>
            )}
            {a.sample.length > 0 && (
              <Suspense
                fallback={
                  <Center h={280}>
                    <Loader size="sm" />
                  </Center>
                }>
                <PreviewMap samples={a.sample} order={order} />
              </Suspense>
            )}
          </>
        )}
      </Stack>
    </Paper>
  );
}

function ReadyImport({ imp, importers, tracks }: { imp: ImportDto; importers: ImporterInfo[]; tracks: Track[] }) {
  const user = useUser();
  const queryClient = useQueryClient();
  const tz = user.timezone;
  const importerOf = (id: string) => importers.find((i) => i.id === id);
  const writable = tracks.filter((t) => t.access !== "read");
  const [states, setStates] = useState<SectionState[]>(() =>
    imp.sections.map((s) =>
      initialSection(
        s,
        importerOf(s.importerId),
        imp.run?.sections.find((r) => r.importerId === s.importerId),
        (id) => writable.some((t) => t.id === id),
      ),
    ),
  );
  const [from, setFrom] = useState<string | null>(imp.run?.from ? dayKey(imp.run.from, tz) : null);
  const [to, setTo] = useState<string | null>(imp.run?.to ? dayKey(imp.run.to - 1, tz) : null);

  const run = useMutation({
    mutationFn: () => {
      // Device grouping (e.g. Records.json) also decides where the same devices' visits go.
      const sharedTargets = sharedMapping();
      const sections: RunSection[] = imp.sections.map((section, i) => {
        const st = states[i]!;
        const own = sectionMapping(section, st);
        const mapping = st.grouping
          ? own
          : Object.fromEntries(Object.entries(own).map(([k, t]) => [k, sharedTargets.get(k) ?? t]));
        return {
          importerId: section.importerId,
          skip: st.skip || !section.analysis,
          mapping,
          defaultTarget: section.analysis?.needsDefaultTrack ? toTarget(st.fallback, "import") : undefined,
          options: st.options,
        };
      });
      const body: RunImportRequest = {
        sections,
        from: from ? dayRange(from, tz).from : null,
        to: to ? dayRange(to, tz).to : null,
      };
      return api.imports.run(imp.id, body);
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.imports }),
    onError: (err) => notifyError(err, "Couldn't start the import"),
  });

  const runnable = imp.sections.some((s, i) => s.analysis && !states[i]?.skip);

  function sharedMapping(): Map<string, SourceTarget> {
    const out = new Map<string, SourceTarget>();
    imp.sections.forEach((section, i) => {
      const st = states[i]!;
      if (!st.grouping || st.skip) return;
      for (const [k, t] of Object.entries(sectionMapping(section, st))) out.set(k, t);
    });
    return out;
  }
  const sharedKeys = new Set(sharedMapping().keys());

  return (
    <Stack>
      {imp.duplicateOf.length > 0 && (
        <Alert color="yellow">
          Some of these files were imported before. Running again only adds records that aren't already there.
        </Alert>
      )}
      {imp.unrecognised.length > 0 && (
        <Alert color="gray" title={`${imp.unrecognised.length} file(s) weren't recognised and will be ignored`}>
          <Text size="xs" style={{ wordBreak: "break-all" }}>
            {imp.unrecognised.slice(0, 15).join(", ")}
            {imp.unrecognised.length > 15 && ` and ${imp.unrecognised.length - 15} more`}
          </Text>
        </Alert>
      )}
      {imp.sections.length === 0 && <Alert color="red">Nothing in this upload could be imported.</Alert>}
      {imp.sections.map((s, i) => (
        <SectionReview
          key={s.importerId}
          section={s}
          importer={importerOf(s.importerId)}
          state={states[i]!}
          setState={(next) => setStates((prev) => prev.map((p, j) => (j === i ? next : p)))}
          tracks={writable}
          tz={tz}
          shared={states[i]?.grouping ? new Set() : sharedKeys}
        />
      ))}
      <Group align="end">
        <DatePickerInput label="Only from" placeholder="Any time" clearable value={from} onChange={setFrom} w={180} />
        <DatePickerInput label="Only until" placeholder="Any time" clearable value={to} onChange={setTo} w={180} />
        <Box style={{ flex: 1 }} />
        <CancelButton imp={imp} />
        <Button onClick={() => run.mutate()} loading={run.isPending} disabled={!runnable}>
          Run import
        </Button>
      </Group>
    </Stack>
  );
}

/** A cancelled run is taking back what it wrote. */
const isCancelling = (imp: ImportDto) => imp.progress?.phase === "cancelling";

function CancelButton({ imp }: { imp: ImportDto }) {
  const queryClient = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api.imports.cancel(imp.id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.imports }),
    onError: (err) => notifyError(err),
  });
  return (
    <Button
      variant="default"
      onClick={() => cancel.mutate()}
      loading={cancel.isPending || isCancelling(imp)}
      title={imp.status === "running" ? "Stops the import and removes what it has added so far" : undefined}>
      Cancel
    </Button>
  );
}

function ProgressView({ imp }: { imp: ImportDto }) {
  const p = imp.progress;
  const fraction = p?.bytesTotal ? (p.bytesDone ?? 0) / p.bytesTotal : null;
  return (
    <Stack gap="xs">
      <Text size="sm">
        {p?.section ? `${p.section}: ` : ""}
        {isCancelling(imp) ? "cancelling: removing what it had added" : (p?.phase ?? imp.status)}
        {p?.rows ? ` · ${formatCount(p.rows)} records` : ""}
        {p?.bytesTotal ? ` · ${formatBytes(p.bytesDone ?? 0)} of ${formatBytes(p.bytesTotal)}` : ""}
      </Text>
      <Progress value={fraction === null ? 100 : fraction * 100} animated striped={fraction === null} />
    </Stack>
  );
}

function ActiveImport({ imp, importers, tracks }: { imp: ImportDto; importers: ImporterInfo[]; tracks: Track[] }) {
  return (
    <Paper withBorder p="md" shadow="xs">
      <Stack>
        <Group justify="space-between">
          <div>
            <Text fw={700}>{importTitle(imp)}</Text>
            <Text size="xs" c="dimmed">
              {formatBytes(imp.files.reduce((s, f) => s + f.size, 0))} · started {formatAgo(imp.createdAt)}
            </Text>
          </div>
          <Badge color={isCancelling(imp) ? "gray" : STATUS_COLOR[imp.status]}>
            {isCancelling(imp) ? "cancelling" : imp.status}
          </Badge>
        </Group>
        {imp.status === "ready" ? (
          <ReadyImport imp={imp} importers={importers} tracks={tracks} />
        ) : (
          <Group align="end">
            <Box style={{ flex: 1 }}>
              <ProgressView imp={imp} />
            </Box>
            <CancelButton imp={imp} />
          </Group>
        )}
      </Stack>
    </Paper>
  );
}

// ---------------------------------------------------------------------------------------------
// History

function importTitle(imp: ImportDto): string {
  const first = imp.files[0]?.name ?? "Import";
  return imp.files.length > 1 ? `${first} and ${imp.files.length - 1} more` : first;
}

function statsLine(imp: ImportDto): string {
  const s = imp.stats;
  if (!s) return "";
  const parts = Object.entries(s.inserted).map(([k, n]) => `${formatCount(n ?? 0)} ${k}`);
  const dup = Object.values(s.duplicates).reduce((a, b) => (a ?? 0) + (b ?? 0), 0) ?? 0;
  if (dup) parts.push(`${formatCount(dup)} already there`);
  if (s.filtered) parts.push(`${formatCount(s.filtered)} outside the date range`);
  if (s.rejected) parts.push(`${formatCount(s.rejected)} rejected`);
  if (s.unresolved) parts.push(`${formatCount(s.unresolved)} unresolved`);
  return parts.join(" · ") || "nothing new";
}

/** Latest day with imported data, for "view on map". */
function lastDay(imp: ImportDto, tz: string): string | null {
  const to = Math.max(
    0,
    ...imp.sections.flatMap((s) => (s.analysis?.sources ?? []).filter((x) => x.points > 0).map((x) => x.to ?? 0)),
  );
  return to > 0 ? dayKey(to, tz) : null;
}

/** Data it wrote is still there: undo it to remove that. */
const holdsData = (imp: ImportDto) =>
  imp.status === "done" ||
  (imp.status === "failed" && imp.startedAt !== null) ||
  // Cancelled before cancelling took its data back.
  (imp.status === "cancelled" && imp.stats !== null);

/** Cancelled (with nothing kept): its files and analysis are still there to run again. */
const canRetry = (imp: ImportDto) => imp.status === "cancelled" && imp.stats === null;

const canDelete = (imp: ImportDto) =>
  imp.status === "undone" || canRetry(imp) || (imp.status === "failed" && imp.startedAt === null);

function resultLine(imp: ImportDto): string {
  if (imp.error) return imp.error;
  if (canRetry(imp)) return "Stopped; nothing was kept";
  return statsLine(imp);
}

function History({ items, tracks }: { items: ImportDto[]; tracks: Track[] }) {
  const user = useUser();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<{ imp: ImportDto; action: "undo" | "delete" } | null>(null);
  const [details, setDetails] = useState<ImportDto | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: qk.imports });
  const undo = useMutation({
    mutationFn: (id: string) => api.imports.undo(id),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
    onError: (err) => notifyError(err, "Couldn't undo"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.imports.remove(id),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
    onError: (err) => notifyError(err, "Couldn't delete"),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.imports.retry(id),
    onSuccess: () => {
      refresh();
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    onError: (err) => notifyError(err, "Couldn't try again"),
  });
  const trackName = (id: string) => tracks.find((t) => t.id === id)?.name;

  if (items.length === 0) return null;
  return (
    <Stack gap="xs">
      <Title order={4}>History</Title>
      <Paper withBorder>
        <Table verticalSpacing="sm" highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Import</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Result</Table.Th>
              <Table.Th>Tracks</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.map((imp) => {
              const day = lastDay(imp, user.timezone);
              const names = (imp.stats?.trackIds ?? []).map(trackName).filter(Boolean);
              const undoing = imp.progress?.phase?.startsWith("undo");
              return (
                <Table.Tr key={imp.id}>
                  <Table.Td>
                    <Text size="sm" style={{ wordBreak: "break-all" }}>
                      {importTitle(imp)}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {formatDateTime(imp.createdAt, user.timezone)}
                      {imp.stats?.durationMs ? ` · took ${Math.round(imp.stats.durationMs / 1000)} s` : ""}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Badge color={STATUS_COLOR[imp.status]} variant="light">
                      {undoing ? "undoing" : imp.status}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{resultLine(imp)}</Text>
                    {(imp.stats?.rejected || imp.stats?.unresolved) && (
                      <Anchor size="xs" onClick={() => setDetails(imp)}>
                        details
                      </Anchor>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs">{names.join(", ")}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Group gap="xs" justify="end" wrap="nowrap">
                      {day && imp.status === "done" && (
                        <Button size="xs" variant="subtle" component={Link} to={`/map?day=${day}`}>
                          View on map
                        </Button>
                      )}
                      {holdsData(imp) && !undoing && (
                        <Button
                          size="xs"
                          variant="light"
                          color="red"
                          onClick={() => setConfirm({ imp, action: "undo" })}>
                          Undo
                        </Button>
                      )}
                      {canRetry(imp) && (
                        <Button
                          size="xs"
                          variant="light"
                          loading={retry.isPending && retry.variables === imp.id}
                          onClick={() => retry.mutate(imp.id)}>
                          Try again
                        </Button>
                      )}
                      {canDelete(imp) && (
                        <Button
                          size="xs"
                          variant="subtle"
                          color="red"
                          loading={remove.isPending && remove.variables === imp.id}
                          onClick={() =>
                            // A cancelled import still has its files; deleting those is worth a check.
                            canRetry(imp) ? setConfirm({ imp, action: "delete" }) : remove.mutate(imp.id)
                          }>
                          Delete
                        </Button>
                      )}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Paper>

      <Modal
        opened={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.action === "delete" ? "Delete this import?" : "Undo this import?"}>
        {confirm?.action === "undo" && (
          <Stack>
            <Text size="sm">
              This deletes everything this import added ({statsLine(confirm.imp)}). Tracks it created are deleted if
              they end up empty. Data that was already there before the import is kept.
            </Text>
            <Group justify="end">
              <Button variant="default" onClick={() => setConfirm(null)}>
                Keep it
              </Button>
              <Button color="red" loading={undo.isPending} onClick={() => undo.mutate(confirm.imp.id)}>
                Undo import
              </Button>
            </Group>
          </Stack>
        )}
        {confirm?.action === "delete" && (
          <Stack>
            <Text size="sm">
              This removes it from the list and deletes its uploaded files, so it can't be tried again. Nothing from it
              was kept in your tracks.
            </Text>
            <Group justify="end">
              <Button variant="default" onClick={() => setConfirm(null)}>
                Keep it
              </Button>
              <Button color="red" loading={remove.isPending} onClick={() => remove.mutate(confirm.imp.id)}>
                Delete import
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      <Modal opened={details !== null} onClose={() => setDetails(null)} title="Skipped records" size="lg">
        {details?.stats && (
          <Stack gap="xs">
            {details.stats.unresolvedSamples.length > 0 && (
              <>
                <Text fw={600} size="sm">
                  Unresolved ({formatCount(details.stats.unresolved)})
                </Text>
                {details.stats.unresolvedSamples.map((u, i) => (
                  <Text key={i} size="xs">
                    {u.label}:{" "}
                    <Text span c="dimmed" size="xs">
                      {u.reason}
                    </Text>
                  </Text>
                ))}
              </>
            )}
            {details.stats.rejectedSamples.length > 0 && (
              <>
                <Text fw={600} size="sm">
                  Rejected ({formatCount(details.stats.rejected)}), first {details.stats.rejectedSamples.length}
                </Text>
                {details.stats.rejectedSamples.map((r, i) => (
                  <Text key={i} size="xs">
                    <Code>{r.reason}</Code> {r.detail}
                  </Text>
                ))}
              </>
            )}
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}

// ---------------------------------------------------------------------------------------------

export function ImportsPage() {
  const user = useUser();
  const queryClient = useQueryClient();
  const canUpload = user.role === "admin" || user.canUpload;
  const importers = useQuery({ queryKey: qk.importers, queryFn: () => api.importers(), enabled: canUpload });
  const imports = useQuery({
    queryKey: qk.imports,
    queryFn: () => api.imports.list(),
    enabled: canUpload,
    // SSE pushes changes; polling is only a fallback while something is in progress.
    refetchInterval: (q) => (q.state.data?.items.some((i) => ACTIVE.includes(i.status)) ? 3000 : false),
  });
  const tracks = useQuery({ queryKey: qk.tracks, queryFn: () => api.tracks.list() });

  const { active, past } = useMemo(() => {
    const items = imports.data?.items ?? [];
    return {
      active: items.filter((i) => ACTIVE.includes(i.status)),
      past: items.filter((i) => !ACTIVE.includes(i.status)),
    };
  }, [imports.data]);

  // When an import finishes or is undone, track lists and counts change.
  const doneKey = past.map((p) => `${p.id}:${p.status}`).join(",");
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: qk.tracks });
  }, [doneKey, queryClient]);

  if (!canUpload) {
    return (
      <Stack maw={900}>
        <Title order={2}>Imports</Title>
        <Alert color="yellow">You don't have upload permission. Ask an admin to allow uploads for your account.</Alert>
      </Stack>
    );
  }

  return (
    <Stack maw={1200}>
      <Title order={2}>Imports</Title>
      <Text c="dimmed" size="sm">
        Bring in history from other apps and exports. Each device or source in the files becomes its own track (or goes
        into one you pick). Imported points are kept as raw data, re-importing the same files only adds what's new, and
        every import can be undone.
      </Text>
      {importers.data && <HowTo importers={importers.data.items} />}
      <UploadPanel onCreated={() => void queryClient.invalidateQueries({ queryKey: qk.imports })} />
      {active.map((imp) => (
        <ActiveImport
          key={imp.id}
          imp={imp}
          importers={importers.data?.items ?? []}
          tracks={tracks.data?.items ?? []}
        />
      ))}
      <History items={past} tracks={tracks.data?.items ?? []} />
    </Stack>
  );
}
