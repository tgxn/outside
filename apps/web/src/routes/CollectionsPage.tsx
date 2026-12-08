// Collections (docs/adr/0018-tracks-and-collections.md): folders and collections on the left (pick one,
// ⋯ to edit, style, merge or delete); on the right what's in it: places, notes, and lines & areas, each
// with when it's from, its metadata, bulk changes, styling and "show on map".
import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Menu,
  Modal,
  Pagination,
  Paper,
  ScrollArea,
  Select,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import type {
  Collection,
  FeatureRow,
  Folder,
  ItemStyle,
  NoteListQuery,
  NoteRow,
  PlaceListQuery,
  PlaceRow,
} from "@outside/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorMessage, notifyError } from "../api";
import { useUser } from "../auth";
import { formatCount, formatDateTime, formatDistance } from "../format";
import { MapIcon } from "../icons";
import { contentsOf } from "../map/CollectionRows";
import { StyleModal, type StyleTarget } from "../map/StyleModal";
import { itemCount } from "../places/CollectionPicker";
import {
  CollectionModal,
  CollectionChip,
  collectionLabel,
  NoteModal,
  PlaceModal,
  useCollections,
  useInvalidatePlaces,
} from "../places/common";
import { flatten, MetaRows, PLACE_SOURCE_LABELS, PlaceDetails, placeWhen, sourceLabel } from "../places/PlaceDetails";

const PAGE = 100;

type Filter = { kind: "all" } | { kind: "none" } | { kind: "tag"; id: string } | { kind: "group"; id: string };
type Tab = "places" | "notes" | "lines";

export function CollectionsPage() {
  const maps = useCollections();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>({ kind: "all" });
  const [tab, setTab] = useState<Tab>("places");
  const [styling, setStyling] = useState<StyleTarget | null>(null);
  const [editing, setEditing] = useState<Collection | null>(null);
  const [merging, setMerging] = useState<Collection | null>(null);
  const [deleting, setDeleting] = useState<{ tag?: Collection; group?: Folder } | null>(null);

  const all = maps.data?.collections ?? [];
  const tag = filter.kind === "tag" ? all.find((t) => t.id === filter.id) : undefined;
  const folder = filter.kind === "group" ? maps.data?.folders.find((g) => g.id === filter.id) : undefined;
  const inFolder = (folderId: string) => all.filter((t) => t.folderId === folderId);
  const title = tag?.name ?? folder?.name ?? (filter.kind === "none" ? "In no collection" : "All places & notes");
  const mapLink = tag
    ? `/map?collections=${tag.id}`
    : folder && inFolder(folder.id).length > 0
      ? `/map?collections=${inFolder(folder.id)
          .map((t) => t.id)
          .join(",")}`
      : null;
  // Lines and areas belong to one collection, so they're only listed for one.
  const activeTab: Tab = tab === "lines" && !tag ? "places" : tab;
  const onDeleted = (id: string) => {
    if ((filter.kind === "tag" || filter.kind === "group") && filter.id === id) setFilter({ kind: "all" });
  };

  return (
    <Group align="flex-start" wrap="nowrap" gap="md">
      <FoldersPanel
        filter={filter}
        onFilter={setFilter}
        onEdit={setEditing}
        onStyle={(t) => setStyling({ kind: "map", map: t })}
        onMerge={setMerging}
        onDelete={setDeleting}
      />

      <Stack style={{ flex: 1, minWidth: 0 }} gap="sm">
        <Group justify="space-between" align="flex-start">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Title order={2}>{title}</Title>
            {tag && (
              <Text size="sm" c="dimmed">
                {tag.folderName ? `${tag.folderName} · ` : ""}
                {contentsOf(tag)}
              </Text>
            )}
            {tag?.description && (
              <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
                {tag.description}
              </Text>
            )}
          </Stack>
          <Group gap="xs">
            {tag && (
              <>
                <Button variant="default" onClick={() => setStyling({ kind: "map", map: tag })}>
                  Style…
                </Button>
                <Button variant="default" onClick={() => setEditing(tag)}>
                  Edit…
                </Button>
              </>
            )}
            {mapLink ? (
              <Button leftSection={<MapIcon />} onClick={() => navigate(mapLink)}>
                Show on map
              </Button>
            ) : (
              <Text size="sm" c="dimmed">
                Pick a collection to show it on the map · right-click the map to add a place or note
              </Text>
            )}
          </Group>
        </Group>

        <Tabs value={activeTab} onChange={(v) => setTab((v as Tab) ?? "places")} keepMounted={false}>
          <Tabs.List>
            <Tabs.Tab value="places">Places{tag ? ` (${formatCount(tag.placeCount)})` : ""}</Tabs.Tab>
            <Tabs.Tab value="notes">Notes{tag ? ` (${formatCount(tag.noteCount)})` : ""}</Tabs.Tab>
            {tag && <Tabs.Tab value="lines">Lines & areas ({formatCount(tag.lineCount + tag.areaCount)})</Tabs.Tab>}
          </Tabs.List>
          <Tabs.Panel value="places" pt="sm">
            <PlacesTab filter={filter} map={tag ?? null} onStyle={setStyling} />
          </Tabs.Panel>
          <Tabs.Panel value="notes" pt="sm">
            <NotesTab filter={filter} map={tag ?? null} onStyle={setStyling} />
          </Tabs.Panel>
          {tag && (
            <Tabs.Panel value="lines" pt="sm">
              <LinesTab map={tag} onStyle={setStyling} />
            </Tabs.Panel>
          )}
        </Tabs>
      </Stack>

      {editing && <CollectionModal tag={editing} onClose={() => setEditing(null)} />}
      {styling && <StyleModal target={styling} onClose={() => setStyling(null)} />}
      {merging && <MergeModal tag={merging} tags={all} onClose={() => setMerging(null)} onMerged={onDeleted} />}
      {deleting && <DeleteModal {...deleting} onClose={() => setDeleting(null)} onDeleted={onDeleted} />}
    </Group>
  );
}

// ---------- shared bits ----------

/** "3 places changed · 1 kept: it's only in that collection (delete it instead)". */
function changedMessage(r: { updated: number; kept: number }, noun: string): string {
  const n = (k: number) => `${formatCount(k)} ${noun}${k === 1 ? "" : "s"}`;
  const kept = r.kept
    ? ` · ${n(r.kept)} kept: ${r.kept === 1 ? "it's" : "they're"} only in that collection (delete ${r.kept === 1 ? "it" : "them"} instead)`
    : "";
  return `${n(r.updated)} changed${kept}`;
}

function CollectionMenu({
  label,
  tags,
  onPick,
}: {
  label: string;
  tags: Collection[];
  onPick: (t: Collection) => void;
}) {
  return (
    <Menu position="bottom-start">
      <Menu.Target>
        <Button size="xs" variant="light" disabled={tags.length === 0}>
          {label} ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <ScrollArea.Autosize mah={320}>
          {tags.map((t) => (
            <Menu.Item key={t.id} onClick={() => onPick(t)}>
              {collectionLabel(t)}
            </Menu.Item>
          ))}
        </ScrollArea.Autosize>
      </Menu.Dropdown>
    </Menu>
  );
}

/** Row selection for a page of rows. */
function useSelection<T extends { id: string }>(rows: T[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const header = (
    <Checkbox
      aria-label="Select all on this page"
      checked={allOnPage}
      indeterminate={!allOnPage && rows.some((r) => selected.has(r.id))}
      onChange={() =>
        setSelected((cur) => {
          const next = new Set(cur);
          for (const r of rows)
            if (allOnPage) next.delete(r.id);
            else next.add(r.id);
          return next;
        })
      }
    />
  );
  return { selected, setSelected, toggle, header };
}

function Pager({
  total,
  page,
  onPage,
  noun,
}: {
  total: number;
  page: number;
  onPage: (p: number) => void;
  noun: string;
}) {
  if (total <= PAGE) return null;
  return (
    <Group justify="space-between">
      <Text size="xs" c="dimmed">
        {formatCount(total)} {noun}
      </Text>
      <Pagination size="sm" total={Math.ceil(total / PAGE)} value={page} onChange={onPage} />
    </Group>
  );
}

function RowMenu({ children }: { children: ReactNode }) {
  return (
    <Menu position="bottom-end">
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label="Actions">
          ⋯
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>{children}</Menu.Dropdown>
    </Menu>
  );
}

function ShowOnMap({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <Tooltip label="Show on map">
      <ActionIcon variant="subtle" onClick={() => navigate(to)} aria-label="Show on map">
        <MapIcon />
      </ActionIcon>
    </Tooltip>
  );
}

/** A row's details, under it. */
function DetailRow({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <Table.Tr>
      <Table.Td />
      <Table.Td colSpan={cols - 1}>{children}</Table.Td>
    </Table.Tr>
  );
}

const ownStyle = (s: ItemStyle | null) =>
  s ? (
    <Text size="xs" c={s.color ?? "dimmed"} title="Has its own style">
      ◆
    </Text>
  ) : null;

// ---------- places ----------

function PlacesTab({
  filter,
  map,
  onStyle,
}: {
  filter: Filter;
  map: Collection | null;
  onStyle: (t: StyleTarget) => void;
}) {
  const tz = useUser().timezone;
  const maps = useCollections();
  const invalidate = useInvalidatePlaces();
  const [source, setSource] = useState("all");
  const [search, setSearch] = useState("");
  const [q] = useDebouncedValue(search.trim(), 250);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<PlaceRow | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const query: PlaceListQuery = {
    q: q || undefined,
    collection: filter.kind === "tag" ? filter.id : filter.kind === "none" ? "none" : undefined,
    folder: filter.kind === "group" ? filter.id : undefined,
    source: source === "all" ? undefined : source,
    offset: (page - 1) * PAGE,
    limit: PAGE,
  };
  const places = useQuery({
    queryKey: ["place-list", query],
    queryFn: () => api.places.list(query),
    placeholderData: keepPreviousData,
  });
  const rows = places.data?.items ?? [];
  const sel = useSelection(rows);
  const tagById = useMemo(() => new Map((maps.data?.collections ?? []).map((t) => [t.id, t])), [maps.data]);
  const selectedTags = new Set(rows.filter((r) => sel.selected.has(r.id)).flatMap((r) => r.collectionIds));

  const setTags = useMutation({
    mutationFn: (b: { add?: string[]; remove?: string[] }) =>
      api.places.setCollections({ placeIds: [...sel.selected], keepInOne: true, ...b }),
    onSuccess: async (r) => {
      await invalidate();
      notifications.show({ message: changedMessage(r, "place") });
    },
    onError: (err) => notifyError(err, "Couldn't change their collections"),
  });
  const remove = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await api.places.remove(id);
    },
    onSuccess: async () => {
      sel.setSelected(new Set());
      await invalidate();
    },
    onError: (err) => notifyError(err, "Couldn't delete"),
  });
  const styleRows = (ids: string[], first: PlaceRow | undefined) =>
    onStyle({
      kind: "items",
      title: ids.length === 1 ? `“${first?.name ?? "place"}”` : `${ids.length} places`,
      places: ids,
      style: first?.style ?? null,
      map,
    });

  // Visited places belong to tracks (their visits), not here.
  const sources = [
    { value: "all", label: "All sources" },
    ...(maps.data?.placeSources ?? [])
      .filter((s) => s.source !== "google-visit")
      .map((s) => ({
        value: s.source,
        label: `${PLACE_SOURCE_LABELS[s.source] ?? s.source} (${formatCount(s.count)})`,
      })),
  ];

  return (
    <Stack gap="sm">
      <Group>
        <TextInput
          placeholder="Search names and notes"
          value={search}
          onChange={(e) => {
            setSearch(e.currentTarget.value);
            setPage(1);
          }}
          style={{ flex: 1 }}
        />
        <Select
          data={sources}
          value={source}
          allowDeselect={false}
          onChange={(v) => {
            setSource(v ?? "all");
            setPage(1);
          }}
          w={260}
        />
      </Group>

      {sel.selected.size > 0 && (
        <Paper withBorder p="xs">
          <Group gap="xs">
            <Text size="sm" fw={600}>
              {formatCount(sel.selected.size)} selected
            </Text>
            <CollectionMenu
              label="Add to"
              tags={maps.data?.collections ?? []}
              onPick={(t) => setTags.mutate({ add: [t.id] })}
            />
            <CollectionMenu
              label="Remove from"
              tags={(maps.data?.collections ?? []).filter((t) => selectedTags.has(t.id))}
              onPick={(t) => setTags.mutate({ remove: [t.id] })}
            />
            <Button
              size="xs"
              variant="light"
              onClick={() =>
                styleRows(
                  [...sel.selected],
                  rows.find((r) => sel.selected.has(r.id)),
                )
              }>
              Style…
            </Button>
            <Button
              size="xs"
              variant="subtle"
              color="red"
              loading={remove.isPending}
              onClick={() =>
                window.confirm(`Delete ${sel.selected.size} place${sel.selected.size === 1 ? "" : "s"}?`) &&
                remove.mutate([...sel.selected])
              }>
              Delete
            </Button>
            <Button size="xs" variant="subtle" color="gray" onClick={() => sel.setSelected(new Set())}>
              Clear
            </Button>
          </Group>
        </Paper>
      )}

      {places.error && <Alert color="red">{errorMessage(places.error)}</Alert>}
      <Table striped highlightOnHover verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={36}>{sel.header}</Table.Th>
            <Table.Th>Name</Table.Th>
            <Table.Th>Collections</Table.Th>
            <Table.Th>When</Table.Th>
            <Table.Th w={72} />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((p) => (
            <Fragment key={p.id}>
              <Table.Tr>
                <Table.Td>
                  <Checkbox
                    aria-label={`Select ${p.name}`}
                    checked={sel.selected.has(p.id)}
                    onChange={() => sel.toggle(p.id)}
                  />
                </Table.Td>
                <Table.Td maw={340}>
                  <Group gap={6} wrap="nowrap">
                    <UnstyledButton onClick={() => setOpen(open === p.id ? null : p.id)} style={{ minWidth: 0 }}>
                      <Text size="sm" fw={500} truncate>
                        {p.name}
                      </Text>
                    </UnstyledButton>
                    {ownStyle(p.style)}
                  </Group>
                  {p.notes && (
                    <Text size="xs" c="dimmed" truncate>
                      {p.notes}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Group gap={4}>
                    {p.collectionIds.map((id) => {
                      const t = tagById.get(id);
                      return t ? <CollectionChip key={id} tag={t} /> : null;
                    })}
                  </Group>
                </Table.Td>
                <Table.Td>
                  <Text size="xs" c="dimmed">
                    {placeWhen(p.source, p.ts, p.createdAt, tz) ?? "—"}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {sourceLabel(p.source)}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Group gap={2} wrap="nowrap">
                    <ShowOnMap to={`/map?place=${p.id}`} />
                    <RowMenu>
                      <Menu.Item onClick={() => setOpen(open === p.id ? null : p.id)}>
                        {open === p.id ? "Hide details" : "Details"}
                      </Menu.Item>
                      <Menu.Item onClick={() => setEditing(p)}>Edit…</Menu.Item>
                      <Menu.Item onClick={() => styleRows([p.id], p)}>Style…</Menu.Item>
                      <Menu.Divider />
                      <Menu.Item
                        color="red"
                        onClick={() => window.confirm(`Delete “${p.name}”?`) && remove.mutate([p.id])}>
                        Delete
                      </Menu.Item>
                    </RowMenu>
                  </Group>
                </Table.Td>
              </Table.Tr>
              {open === p.id && (
                <DetailRow cols={5}>
                  <PlaceDetails id={p.id} source={p.source} ts={p.ts} createdAt={p.createdAt} defaultOpen />
                </DetailRow>
              )}
            </Fragment>
          ))}
        </Table.Tbody>
      </Table>
      {places.isLoading && <Loader size="sm" />}
      {places.data && rows.length === 0 && (
        <Text c="dimmed" size="sm">
          No places here.
        </Text>
      )}
      {places.data && <Pager total={places.data.total} page={page} onPage={setPage} noun="places" />}
      {editing && <PlaceModal place={editing} onClose={() => setEditing(null)} />}
    </Stack>
  );
}

// ---------- notes ----------

function NotesTab({
  filter,
  map,
  onStyle,
}: {
  filter: Filter;
  map: Collection | null;
  onStyle: (t: StyleTarget) => void;
}) {
  const tz = useUser().timezone;
  const maps = useCollections();
  const invalidate = useInvalidatePlaces();
  const [search, setSearch] = useState("");
  const [q] = useDebouncedValue(search.trim(), 250);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<NoteRow | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const query: NoteListQuery = {
    q: q || undefined,
    collection: filter.kind === "tag" ? filter.id : filter.kind === "none" ? "none" : undefined,
    folder: filter.kind === "group" ? filter.id : undefined,
    offset: (page - 1) * PAGE,
    limit: PAGE,
  };
  const notes = useQuery({
    queryKey: ["note-list", query],
    queryFn: () => api.notes.list(query),
    placeholderData: keepPreviousData,
  });
  const rows = notes.data?.items ?? [];
  const sel = useSelection(rows);
  const tagById = useMemo(() => new Map((maps.data?.collections ?? []).map((t) => [t.id, t])), [maps.data]);
  const selectedTags = new Set(rows.filter((r) => sel.selected.has(r.id)).flatMap((r) => r.collectionIds));

  const setTags = useMutation({
    mutationFn: (b: { add?: string[]; remove?: string[] }) =>
      api.notes.setCollections({ noteIds: [...sel.selected], keepInOne: true, ...b }),
    onSuccess: async (r) => {
      await invalidate();
      notifications.show({ message: changedMessage(r, "note") });
    },
    onError: (err) => notifyError(err, "Couldn't change their collections"),
  });
  const remove = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await api.notes.remove(id);
    },
    onSuccess: async () => {
      sel.setSelected(new Set());
      await invalidate();
    },
    onError: (err) => notifyError(err, "Couldn't delete"),
  });
  const styleRows = (ids: string[], first: NoteRow | undefined) =>
    onStyle({
      kind: "items",
      title: ids.length === 1 ? `“${first?.title ?? "note"}”` : `${ids.length} notes`,
      notes: ids,
      style: first?.style ?? null,
      map,
    });

  return (
    <Stack gap="sm">
      <TextInput
        placeholder="Search titles and text"
        value={search}
        onChange={(e) => {
          setSearch(e.currentTarget.value);
          setPage(1);
        }}
      />
      {sel.selected.size > 0 && (
        <Paper withBorder p="xs">
          <Group gap="xs">
            <Text size="sm" fw={600}>
              {formatCount(sel.selected.size)} selected
            </Text>
            <CollectionMenu
              label="Add to"
              tags={maps.data?.collections ?? []}
              onPick={(t) => setTags.mutate({ add: [t.id] })}
            />
            <CollectionMenu
              label="Remove from"
              tags={(maps.data?.collections ?? []).filter((t) => selectedTags.has(t.id))}
              onPick={(t) => setTags.mutate({ remove: [t.id] })}
            />
            <Button
              size="xs"
              variant="light"
              onClick={() =>
                styleRows(
                  [...sel.selected],
                  rows.find((r) => sel.selected.has(r.id)),
                )
              }>
              Style…
            </Button>
            <Button
              size="xs"
              variant="subtle"
              color="red"
              loading={remove.isPending}
              onClick={() =>
                window.confirm(`Delete ${sel.selected.size} note${sel.selected.size === 1 ? "" : "s"}?`) &&
                remove.mutate([...sel.selected])
              }>
              Delete
            </Button>
            <Button size="xs" variant="subtle" color="gray" onClick={() => sel.setSelected(new Set())}>
              Clear
            </Button>
          </Group>
        </Paper>
      )}
      {notes.error && <Alert color="red">{errorMessage(notes.error)}</Alert>}
      <Table striped highlightOnHover verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={36}>{sel.header}</Table.Th>
            <Table.Th>Note</Table.Th>
            <Table.Th>Collections</Table.Th>
            <Table.Th>When</Table.Th>
            <Table.Th w={72} />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((n) => (
            <Fragment key={n.id}>
              <Table.Tr>
                <Table.Td>
                  <Checkbox
                    aria-label="Select note"
                    checked={sel.selected.has(n.id)}
                    onChange={() => sel.toggle(n.id)}
                  />
                </Table.Td>
                <Table.Td maw={340}>
                  <Group gap={6} wrap="nowrap">
                    <UnstyledButton onClick={() => setOpen(open === n.id ? null : n.id)} style={{ minWidth: 0 }}>
                      <Text size="sm" fw={500} truncate>
                        {n.title || "Note"}
                      </Text>
                    </UnstyledButton>
                    {ownStyle(n.style)}
                  </Group>
                  {n.body && (
                    <Text size="xs" c="dimmed" truncate>
                      {n.body}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Group gap={4}>
                    {n.collectionIds.map((id) => {
                      const t = tagById.get(id);
                      return t ? <CollectionChip key={id} tag={t} /> : null;
                    })}
                  </Group>
                </Table.Td>
                <Table.Td>
                  <Text size="xs" c="dimmed">
                    {formatDateTime(n.ts, tz)}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Group gap={2} wrap="nowrap">
                    <ShowOnMap to={`/map?note=${n.id}`} />
                    <RowMenu>
                      <Menu.Item onClick={() => setOpen(open === n.id ? null : n.id)}>
                        {open === n.id ? "Hide details" : "Details"}
                      </Menu.Item>
                      <Menu.Item onClick={() => setEditing(n)}>Edit…</Menu.Item>
                      <Menu.Item onClick={() => styleRows([n.id], n)}>Style…</Menu.Item>
                      <Menu.Divider />
                      <Menu.Item
                        color="red"
                        onClick={() => window.confirm("Delete this note?") && remove.mutate([n.id])}>
                        Delete
                      </Menu.Item>
                    </RowMenu>
                  </Group>
                </Table.Td>
              </Table.Tr>
              {open === n.id && (
                <DetailRow cols={5}>
                  <Stack gap={4}>
                    {n.body && (
                      <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
                        {n.body}
                      </Text>
                    )}
                    <MetaRows
                      rows={[
                        ["when", formatDateTime(n.ts, tz)],
                        ["where", `${n.lat.toFixed(5)}, ${n.lon.toFixed(5)}`],
                        ["added", formatDateTime(n.createdAt, tz)],
                        ["edited", formatDateTime(n.updatedAt, tz)],
                      ]}
                    />
                  </Stack>
                </DetailRow>
              )}
            </Fragment>
          ))}
        </Table.Tbody>
      </Table>
      {notes.isLoading && <Loader size="sm" />}
      {notes.data && rows.length === 0 && (
        <Text c="dimmed" size="sm">
          No notes here. Right-click the map to write one.
        </Text>
      )}
      {notes.data && <Pager total={notes.data.total} page={page} onPage={setPage} noun="notes" />}
      {editing && <NoteModal note={editing} onClose={() => setEditing(null)} />}
    </Stack>
  );
}

// ---------- lines & areas ----------

function measure(f: FeatureRow): string {
  if (f.kind === "area" && f.areaM2 !== null)
    return f.areaM2 >= 1_000_000
      ? `${(f.areaM2 / 1_000_000).toFixed(2)} km²`
      : `${formatCount(Math.round(f.areaM2))} m²`;
  if (f.lengthM !== null) return formatDistance(f.lengthM);
  return "—";
}

function LinesTab({ map, onStyle }: { map: Collection; onStyle: (t: StyleTarget) => void }) {
  const tz = useUser().timezone;
  const maps = useCollections();
  const invalidate = useInvalidatePlaces();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const query = { collection: map.id, offset: (page - 1) * PAGE, limit: PAGE };
  const features = useQuery({
    queryKey: ["feature-list", query],
    queryFn: () => api.features.list(query),
    placeholderData: keepPreviousData,
  });
  const rows = features.data?.items ?? [];
  const sel = useSelection(rows);
  const others = (maps.data?.collections ?? []).filter((t) => t.id !== map.id);
  const move = useMutation({
    mutationFn: async ({ ids, to }: { ids: string[]; to: string }) => {
      for (const id of ids) await api.features.update(id, { collectionId: to });
    },
    onSuccess: async () => {
      sel.setSelected(new Set());
      await invalidate();
    },
    onError: (err) => notifyError(err, "Couldn't move"),
  });
  const remove = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await api.features.remove(id);
    },
    onSuccess: async () => {
      sel.setSelected(new Set());
      await invalidate();
    },
    onError: (err) => notifyError(err, "Couldn't delete"),
  });
  const styleRows = (ids: string[], first: FeatureRow | undefined) =>
    onStyle({
      kind: "items",
      title: ids.length === 1 ? `“${first?.name ?? "line or area"}”` : `${ids.length} lines and areas`,
      features: ids,
      style: first?.style ?? null,
      map,
    });

  return (
    <Stack gap="sm">
      {sel.selected.size > 0 && (
        <Paper withBorder p="xs">
          <Group gap="xs">
            <Text size="sm" fw={600}>
              {formatCount(sel.selected.size)} selected
            </Text>
            <CollectionMenu
              label="Move to"
              tags={others}
              onPick={(t) => move.mutate({ ids: [...sel.selected], to: t.id })}
            />
            <Button
              size="xs"
              variant="light"
              onClick={() =>
                styleRows(
                  [...sel.selected],
                  rows.find((r) => sel.selected.has(r.id)),
                )
              }>
              Style…
            </Button>
            <Button
              size="xs"
              variant="subtle"
              color="red"
              loading={remove.isPending}
              onClick={() => window.confirm(`Delete ${sel.selected.size}?`) && remove.mutate([...sel.selected])}>
              Delete
            </Button>
            <Button size="xs" variant="subtle" color="gray" onClick={() => sel.setSelected(new Set())}>
              Clear
            </Button>
          </Group>
        </Paper>
      )}
      {features.error && <Alert color="red">{errorMessage(features.error)}</Alert>}
      <Table striped highlightOnHover verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th w={36}>{sel.header}</Table.Th>
            <Table.Th>Name</Table.Th>
            <Table.Th>Kind</Table.Th>
            <Table.Th>Size</Table.Th>
            <Table.Th>Added</Table.Th>
            <Table.Th w={72} />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((f) => (
            <Fragment key={f.id}>
              <Table.Tr>
                <Table.Td>
                  <Checkbox aria-label="Select" checked={sel.selected.has(f.id)} onChange={() => sel.toggle(f.id)} />
                </Table.Td>
                <Table.Td maw={340}>
                  <Group gap={6} wrap="nowrap">
                    <UnstyledButton onClick={() => setOpen(open === f.id ? null : f.id)} style={{ minWidth: 0 }}>
                      <Text size="sm" fw={500} truncate>
                        {f.name ?? (f.kind === "area" ? "Area" : "Line")}
                      </Text>
                    </UnstyledButton>
                    {ownStyle(f.style)}
                  </Group>
                </Table.Td>
                <Table.Td>
                  <Text size="xs" c="dimmed">
                    {f.kind === "area" ? "Area" : f.kind === "line" ? "Line" : "Points"} · {f.geometryType}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="xs">{measure(f)}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="xs" c="dimmed">
                    {formatDateTime(f.createdAt, tz)}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Group gap={2} wrap="nowrap">
                    <ShowOnMap to={`/map?collections=${map.id}`} />
                    <RowMenu>
                      <Menu.Item onClick={() => setOpen(open === f.id ? null : f.id)}>
                        {open === f.id ? "Hide details" : "Details"}
                      </Menu.Item>
                      <Menu.Item onClick={() => styleRows([f.id], f)}>Style…</Menu.Item>
                      <Menu.Divider />
                      <Menu.Item color="red" onClick={() => window.confirm("Delete it?") && remove.mutate([f.id])}>
                        Delete
                      </Menu.Item>
                    </RowMenu>
                  </Group>
                </Table.Td>
              </Table.Tr>
              {open === f.id && (
                <DetailRow cols={6}>
                  <MetaRows rows={flatten(f.properties)} />
                </DetailRow>
              )}
            </Fragment>
          ))}
        </Table.Tbody>
      </Table>
      {features.isLoading && <Loader size="sm" />}
      {features.data && rows.length === 0 && (
        <Text c="dimmed" size="sm">
          No lines or areas in this collection.
        </Text>
      )}
      {features.data && <Pager total={features.data.total} page={page} onPage={setPage} noun="lines and areas" />}
    </Stack>
  );
}

// ---------- folders panel ----------

function FoldersPanel({
  filter,
  onFilter,
  onEdit,
  onStyle,
  onMerge,
  onDelete,
}: {
  filter: Filter;
  onFilter: (f: Filter) => void;
  onEdit: (t: Collection) => void;
  onStyle: (t: Collection) => void;
  onMerge: (t: Collection) => void;
  onDelete: (d: { tag?: Collection; group?: Folder }) => void;
}) {
  const maps = useCollections();
  const navigate = useNavigate();
  const [newMap, setNewMap] = useState<{ folderId?: string | null } | null>(null);
  const [folderModal, setFolderModal] = useState<{ group?: Folder } | null>(null);
  const tags = maps.data?.collections ?? [];
  const folders = maps.data?.folders ?? [];
  const loose = tags.filter((t) => !t.folderId);
  const active = (f: Filter) => f.kind === filter.kind && ("id" in f ? "id" in filter && f.id === filter.id : true);

  const row = (f: Filter, name: ReactNode, count: number | null, menu?: ReactNode, indent = false) => (
    <Group key={"id" in f ? f.id : f.kind} gap={4} wrap="nowrap" pl={indent ? "sm" : 0}>
      <UnstyledButton
        onClick={() => onFilter(f)}
        px={6}
        py={3}
        style={{
          flex: 1,
          minWidth: 0,
          borderRadius: 4,
          background: active(f) ? "var(--mantine-color-default-hover)" : undefined,
        }}>
        <Group gap={6} wrap="nowrap" justify="space-between">
          <Text size="sm" truncate fw={active(f) ? 700 : 400}>
            {name}
          </Text>
          {count !== null && (
            <Text size="xs" c="dimmed">
              {formatCount(count)}
            </Text>
          )}
        </Group>
      </UnstyledButton>
      {menu ?? <span style={{ width: 44 }} />}
    </Group>
  );

  const tagMenu = (t: Collection) => (
    <Group gap={0} wrap="nowrap">
      <Tooltip label="Show on map">
        <ActionIcon
          size="sm"
          variant="subtle"
          onClick={() => navigate(`/map?collections=${t.id}`)}
          aria-label={`Show ${t.name} on map`}>
          <MapIcon />
        </ActionIcon>
      </Tooltip>
      <Menu position="bottom-end">
        <Menu.Target>
          <ActionIcon size="sm" variant="subtle" color="gray" aria-label={`${t.name} actions`}>
            ⋯
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={() => navigate(`/map?collections=${t.id}`)}>Show on map</Menu.Item>
          <Menu.Item onClick={() => onEdit(t)}>Edit…</Menu.Item>
          <Menu.Item onClick={() => onStyle(t)}>Style…</Menu.Item>
          <Menu.Item disabled={t.system !== null} onClick={() => onMerge(t)}>
            Merge into…
          </Menu.Item>
          <Menu.Divider />
          <Menu.Item color="red" disabled={t.system !== null} onClick={() => onDelete({ tag: t })}>
            Delete collection
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );

  return (
    <Paper withBorder p="sm" w={290} style={{ flexShrink: 0 }}>
      <Stack gap={2}>
        <Group justify="space-between" mb={4}>
          <Text size="xs" fw={700} c="dimmed" tt="uppercase">
            Collections
          </Text>
          <Group gap={4}>
            <Button size="compact-xs" variant="subtle" onClick={() => setFolderModal({})}>
              + Folder
            </Button>
            <Button size="compact-xs" variant="light" onClick={() => setNewMap({})}>
              + Collection
            </Button>
          </Group>
        </Group>
        {row({ kind: "all" }, "All places & notes", null)}
        {row({ kind: "none" }, "In no collection", null)}
        {maps.isLoading && <Loader size="xs" m="xs" />}
        {loose.map((t) => row({ kind: "tag", id: t.id }, <MapName tag={t} />, itemCount(t), tagMenu(t)))}
        {folders.map((g) => (
          <Stack key={g.id} gap={2} mt={6}>
            {row(
              { kind: "group", id: g.id },
              <b>{g.name}</b>,
              g.collectionCount,
              <Menu position="bottom-end">
                <Menu.Target>
                  <ActionIcon size="sm" variant="subtle" color="gray" aria-label={`${g.name} actions`}>
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    disabled={!tags.some((t) => t.folderId === g.id)}
                    onClick={() =>
                      navigate(
                        `/map?collections=${tags
                          .filter((t) => t.folderId === g.id)
                          .map((t) => t.id)
                          .join(",")}`,
                      )
                    }>
                    Show all on map
                  </Menu.Item>
                  <Menu.Item onClick={() => setNewMap({ folderId: g.id })}>New collection in {g.name}…</Menu.Item>
                  <Menu.Item onClick={() => setFolderModal({ group: g })}>Rename…</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item color="red" onClick={() => onDelete({ group: g })}>
                    Delete folder
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>,
            )}
            {tags
              .filter((t) => t.folderId === g.id)
              .map((t) => row({ kind: "tag", id: t.id }, <MapName tag={t} />, itemCount(t), tagMenu(t), true))}
          </Stack>
        ))}
      </Stack>

      {newMap && (
        <CollectionModal
          defaultFolderId={newMap.folderId}
          onClose={(created) => {
            setNewMap(null);
            if (created) onFilter({ kind: "tag", id: created.id });
          }}
        />
      )}
      {folderModal && <FolderModal group={folderModal.group} onClose={() => setFolderModal(null)} />}
    </Paper>
  );
}

function MapName({ tag }: { tag: Collection }) {
  return (
    <>
      <span style={{ color: tag.color ?? undefined }}>●</span> {tag.name}
    </>
  );
}

function FolderModal({ group, onClose }: { group?: Folder; onClose: () => void }) {
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(group?.name ?? "");
  const save = useMutation({
    mutationFn: () =>
      group ? api.folders.update(group.id, { name: name.trim() }) : api.folders.create({ name: name.trim() }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={group ? "Rename folder" : "New folder"}>
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function MergeModal({
  tag,
  tags,
  onClose,
  onMerged,
}: {
  tag: Collection;
  tags: Collection[];
  onClose: () => void;
  onMerged: (id: string) => void;
}) {
  const invalidate = useInvalidatePlaces();
  const [into, setInto] = useState<string | null>(null);
  const merge = useMutation({
    mutationFn: () => api.collections.merge(tag.id, into!),
    onSuccess: async (t) => {
      await invalidate();
      notifications.show({ message: `Merged “${tag.name}” into “${t.name}”` });
      onMerged(tag.id);
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={`Merge “${tag.name}”`}>
      <Stack>
        {merge.error && <Alert color="red">{errorMessage(merge.error)}</Alert>}
        <Text size="sm">
          Everything in it ({contentsOf(tag)}) moves to the collection you pick, and “{tag.name}” is deleted.
        </Text>
        <Select
          label="Into"
          searchable
          data={tags.filter((t) => t.id !== tag.id).map((t) => ({ value: t.id, label: collectionLabel(t) }))}
          value={into}
          onChange={setInto}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={merge.isPending} disabled={!into} onClick={() => merge.mutate()}>
            Merge
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function DeleteModal({
  tag,
  group,
  onClose,
  onDeleted,
}: {
  tag?: Collection;
  group?: Folder;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const invalidate = useInvalidatePlaces();
  const remove = useMutation({
    mutationFn: () => (tag ? api.collections.remove(tag.id) : api.folders.remove(group!.id)),
    onSuccess: async () => {
      await invalidate();
      onDeleted(tag?.id ?? group!.id);
      onClose();
    },
  });
  const name = tag?.name ?? group?.name;
  const lines = tag ? tag.lineCount + tag.areaCount : 0;
  return (
    <Modal opened onClose={onClose} title={`Delete “${name}”?`}>
      <Stack>
        {remove.error && <Alert color="red">{errorMessage(remove.error)}</Alert>}
        <Text size="sm">
          {tag
            ? `The collection goes${lines ? `, with its ${formatCount(lines)} lines and areas` : ""}. Its places and notes stay (in their other collections, or in none).`
            : "The folder goes; its collections stay, outside any folder."}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" loading={remove.isPending} onClick={() => remove.mutate()}>
            Delete
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
