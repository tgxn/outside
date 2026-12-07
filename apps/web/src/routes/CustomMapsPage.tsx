// Places & lists (docs/16-maps-and-library.md#places--lists): your lists on the left (pick one to filter,
// ⋯ to edit, merge or delete), places on the right with search, bulk list changes, edit and delete.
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
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import type { LibraryTag, LibraryTagGroup, PlaceListQuery, PlaceRow } from "@outside/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorMessage, notifyError } from "../api";
import { formatCount } from "../format";
import { MapIcon } from "../icons";
import { PLACE_SOURCE_LABELS } from "../library/LibraryBrowser";
import { ListChip, listLabel, ListModal, PlaceModal, useInvalidatePlaces, useLibrary } from "../places/common";
import { formatDate, sourceLabel } from "../places/PlaceDetails";
import { useUser } from "../auth";

const PAGE = 100;

type Filter = { kind: "all" } | { kind: "none" } | { kind: "tag"; id: string } | { kind: "group"; id: string };

export function PlacesPage() {
  const tz = useUser().timezone;
  const lib = useLibrary();
  const navigate = useNavigate();
  const invalidate = useInvalidatePlaces();
  const [filter, setFilter] = useState<Filter>({ kind: "all" });
  const [source, setSource] = useState("all");
  const [search, setSearch] = useState("");
  const [q] = useDebouncedValue(search.trim(), 250);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<PlaceRow | null>(null);

  const query: PlaceListQuery = {
    q: q || undefined,
    tag: filter.kind === "tag" ? filter.id : filter.kind === "none" ? "none" : undefined,
    tagGroup: filter.kind === "group" ? filter.id : undefined,
    source: source === "all" ? undefined : source,
    offset: (page - 1) * PAGE,
    limit: PAGE,
  };
  const places = useQuery({
    queryKey: ["place-list", query],
    queryFn: () => api.managePlaces.list(query),
    placeholderData: keepPreviousData,
  });
  const rows = places.data?.items ?? [];
  // The picked list (or group) has a "Show on map" button: it opens the map with it on.
  const tagsOf = (groupId: string) => (lib.data?.tags ?? []).filter((t) => t.groupId === groupId);
  const filterName =
    filter.kind === "tag"
      ? lib.data?.tags.find((t) => t.id === filter.id)?.name
      : filter.kind === "group"
        ? lib.data?.tagGroups.find((g) => g.id === filter.id)?.name
        : filter.kind === "none"
          ? "In no list"
          : undefined;
  const mapLink =
    filter.kind === "tag"
      ? `/map?lists=${filter.id}`
      : filter.kind === "group" && tagsOf(filter.id).length > 0
        ? `/map?lists=${tagsOf(filter.id)
            .map((t) => t.id)
            .join(",")}`
        : null;
  const tagById = useMemo(() => new Map((lib.data?.tags ?? []).map((t) => [t.id, t])), [lib.data]);

  /** A new filter starts on page 1 with nothing selected. */
  const refilter = (f: () => void) => {
    f();
    setPage(1);
    setSelected(new Set());
  };

  const setTags = useMutation({
    mutationFn: (b: { add?: string[]; remove?: string[] }) =>
      api.managePlaces.setTags({ placeIds: [...selected], ...b }),
    onSuccess: async (r) => {
      await invalidate();
      notifications.show({ message: `${formatCount(r.updated)} place${r.updated === 1 ? "" : "s"} changed` });
    },
    onError: (err) => notifyError(err, "Couldn't change the lists"),
  });
  const removePlaces = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await api.managePlaces.remove(id);
    },
    onSuccess: async () => {
      setSelected(new Set());
      await invalidate();
    },
    onError: (err) => notifyError(err, "Couldn't delete"),
  });

  const sources = [
    { value: "all", label: "All sources (not visited)" },
    ...(lib.data?.placeSources ?? []).map((s) => ({
      value: s.source,
      label: `${PLACE_SOURCE_LABELS[s.source] ?? s.source} (${formatCount(s.count)})`,
    })),
  ];
  const selectedTags = new Set(rows.filter((r) => selected.has(r.id)).flatMap((r) => r.tagIds));
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <Group align="flex-start" wrap="nowrap" gap="md">
      <ListsPanel
        filter={filter}
        onFilter={(f) => refilter(() => setFilter(f))}
        onDeleted={(id) => {
          if ((filter.kind === "tag" || filter.kind === "group") && filter.id === id)
            refilter(() => setFilter({ kind: "all" }));
        }}
      />

      <Stack style={{ flex: 1, minWidth: 0 }} gap="sm">
        <Group justify="space-between">
          <Title order={2}>{filterName ?? "Places"}</Title>
          {mapLink ? (
            <Button leftSection={<MapIcon />} onClick={() => navigate(mapLink)}>
              Show on map
            </Button>
          ) : (
            <Text size="sm" c="dimmed">
              Pick a list to show it on the map · right-click the map to add a place
            </Text>
          )}
        </Group>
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
            onChange={(v) => refilter(() => setSource(v ?? "all"))}
            w={280}
          />
        </Group>

        {selected.size > 0 && (
          <Paper withBorder p="xs">
            <Group gap="xs">
              <Text size="sm" fw={600}>
                {formatCount(selected.size)} selected
              </Text>
              <TagMenu
                label="Add to list"
                tags={lib.data?.tags ?? []}
                onPick={(t) => setTags.mutate({ add: [t.id] })}
              />
              <TagMenu
                label="Remove from list"
                tags={(lib.data?.tags ?? []).filter((t) => selectedTags.has(t.id))}
                onPick={(t) => setTags.mutate({ remove: [t.id] })}
              />
              <Button
                size="xs"
                variant="subtle"
                color="red"
                loading={removePlaces.isPending}
                onClick={() =>
                  window.confirm(`Delete ${selected.size} place${selected.size === 1 ? "" : "s"}?`) &&
                  removePlaces.mutate([...selected])
                }>
                Delete
              </Button>
              <Button size="xs" variant="subtle" color="gray" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </Group>
          </Paper>
        )}

        {places.error && <Alert color="red">{errorMessage(places.error)}</Alert>}
        <Table striped highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={36}>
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
              </Table.Th>
              <Table.Th>Name</Table.Th>
              <Table.Th>Lists</Table.Th>
              <Table.Th>Saved</Table.Th>
              <Table.Th w={72} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((p) => (
              <Table.Tr key={p.id}>
                <Table.Td>
                  <Checkbox
                    aria-label={`Select ${p.name}`}
                    checked={selected.has(p.id)}
                    onChange={() => toggle(p.id)}
                  />
                </Table.Td>
                <Table.Td maw={360}>
                  <Text size="sm" fw={500} truncate>
                    {p.name}
                  </Text>
                  {p.notes && (
                    <Text size="xs" c="dimmed" truncate>
                      {p.notes}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Group gap={4}>
                    {p.tagIds.map((id) => {
                      const t = tagById.get(id);
                      return t ? <ListChip key={id} tag={t} /> : null;
                    })}
                  </Group>
                </Table.Td>
                <Table.Td>
                  {/* When the source says it was saved / reviewed; where it came from is under Edit. */}
                  <Text size="xs" c="dimmed" title={sourceLabel(p.source)}>
                    {p.ts !== null ? formatDate(p.ts, tz) : "—"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Group gap={2} wrap="nowrap">
                    <Tooltip label="Show on map">
                      <ActionIcon
                        variant="subtle"
                        onClick={() => navigate(`/map?place=${p.id}`)}
                        aria-label="Show on map">
                        <MapIcon />
                      </ActionIcon>
                    </Tooltip>
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon variant="subtle" color="gray" aria-label="Place actions">
                          ⋯
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item onClick={() => setEditing(p)}>Edit…</Menu.Item>
                        <Menu.Divider />
                        <Menu.Item
                          color="red"
                          onClick={() => window.confirm(`Delete “${p.name}”?`) && removePlaces.mutate([p.id])}>
                          Delete
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {places.isLoading && <Loader size="sm" />}
        {places.data && rows.length === 0 && (
          <Text c="dimmed" size="sm">
            No places match.
          </Text>
        )}
        {places.data && places.data.total > PAGE && (
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              {formatCount(places.data.total)} places
            </Text>
            <Pagination size="sm" total={Math.ceil(places.data.total / PAGE)} value={page} onChange={setPage} />
          </Group>
        )}
      </Stack>

      {editing && <PlaceModal place={editing} onClose={() => setEditing(null)} />}
    </Group>
  );
}

function TagMenu({ label, tags, onPick }: { label: string; tags: LibraryTag[]; onPick: (t: LibraryTag) => void }) {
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
              {listLabel(t)}
            </Menu.Item>
          ))}
        </ScrollArea.Autosize>
      </Menu.Dropdown>
    </Menu>
  );
}

// ---------- lists panel ----------

function ListsPanel({
  filter,
  onFilter,
  onDeleted,
}: {
  filter: Filter;
  onFilter: (f: Filter) => void;
  onDeleted: (id: string) => void;
}) {
  const lib = useLibrary();
  const navigate = useNavigate();
  const [listModal, setListModal] = useState<{ tag?: LibraryTag; groupId?: string | null } | null>(null);
  const [groupModal, setGroupModal] = useState<{ group?: LibraryTagGroup } | null>(null);
  const [merging, setMerging] = useState<LibraryTag | null>(null);
  const [deleting, setDeleting] = useState<{ tag?: LibraryTag; group?: LibraryTagGroup } | null>(null);
  const tags = lib.data?.tags ?? [];
  const groups = lib.data?.tagGroups ?? [];
  const ungrouped = tags.filter((t) => !t.groupId);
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

  const tagMenu = (t: LibraryTag) => (
    <Group gap={0} wrap="nowrap">
      <Tooltip label="Show on map">
        <ActionIcon
          size="sm"
          variant="subtle"
          onClick={() => navigate(`/map?lists=${t.id}`)}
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
          <Menu.Item onClick={() => navigate(`/map?lists=${t.id}`)}>Show on map</Menu.Item>
          <Menu.Item onClick={() => setListModal({ tag: t })}>Edit…</Menu.Item>
          <Menu.Item onClick={() => setMerging(t)}>Merge into…</Menu.Item>
          <Menu.Divider />
          <Menu.Item color="red" onClick={() => setDeleting({ tag: t })}>
            Delete list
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
            Lists
          </Text>
          <Group gap={4}>
            <Button size="compact-xs" variant="subtle" onClick={() => setGroupModal({})}>
              + Group
            </Button>
            <Button size="compact-xs" variant="light" onClick={() => setListModal({})}>
              + List
            </Button>
          </Group>
        </Group>
        {row({ kind: "all" }, "All places", null)}
        {row({ kind: "none" }, "In no list", null)}
        {lib.isLoading && <Loader size="xs" m="xs" />}
        {ungrouped.map((t) => row({ kind: "tag", id: t.id }, <ListName tag={t} />, t.placeCount, tagMenu(t)))}
        {groups.map((g) => (
          <Stack key={g.id} gap={2} mt={6}>
            {row(
              { kind: "group", id: g.id },
              <b>{g.name}</b>,
              g.placeCount,
              <Menu position="bottom-end">
                <Menu.Target>
                  <ActionIcon size="sm" variant="subtle" color="gray" aria-label={`${g.name} actions`}>
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    disabled={!tags.some((t) => t.groupId === g.id)}
                    onClick={() =>
                      navigate(
                        `/map?lists=${tags
                          .filter((t) => t.groupId === g.id)
                          .map((t) => t.id)
                          .join(",")}`,
                      )
                    }>
                    Show on map
                  </Menu.Item>
                  <Menu.Item onClick={() => setListModal({ groupId: g.id })}>New list in {g.name}…</Menu.Item>
                  <Menu.Item onClick={() => setGroupModal({ group: g })}>Rename…</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item color="red" onClick={() => setDeleting({ group: g })}>
                    Delete group
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>,
            )}
            {tags
              .filter((t) => t.groupId === g.id)
              .map((t) => row({ kind: "tag", id: t.id }, <ListName tag={t} />, t.placeCount, tagMenu(t), true))}
          </Stack>
        ))}
      </Stack>

      {listModal && (
        <ListModal tag={listModal.tag} defaultGroupId={listModal.groupId} onClose={() => setListModal(null)} />
      )}
      {groupModal && <GroupModal group={groupModal.group} onClose={() => setGroupModal(null)} />}
      {merging && <MergeModal tag={merging} tags={tags} onClose={() => setMerging(null)} onMerged={onDeleted} />}
      {deleting && <DeleteListModal {...deleting} onClose={() => setDeleting(null)} onDeleted={onDeleted} />}
    </Paper>
  );
}

function ListName({ tag }: { tag: LibraryTag }) {
  return (
    <>
      <span style={{ color: tag.color ?? undefined }}>●</span> {tag.name}
    </>
  );
}

function GroupModal({ group, onClose }: { group?: LibraryTagGroup; onClose: () => void }) {
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(group?.name ?? "");
  const save = useMutation({
    mutationFn: () =>
      group ? api.tagGroups.update(group.id, { name: name.trim() }) : api.tagGroups.create({ name: name.trim() }),
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={group ? "Rename group" : "New group"}>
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
  tag: LibraryTag;
  tags: LibraryTag[];
  onClose: () => void;
  onMerged: (id: string) => void;
}) {
  const invalidate = useInvalidatePlaces();
  const [into, setInto] = useState<string | null>(null);
  const merge = useMutation({
    mutationFn: () => api.tags.merge(tag.id, into!),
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
          Its {formatCount(tag.placeCount)} places move to the list you pick, maps showing it show that list instead,
          and “{tag.name}” is deleted.
        </Text>
        <Select
          label="Into"
          searchable
          data={tags.filter((t) => t.id !== tag.id).map((t) => ({ value: t.id, label: listLabel(t) }))}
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

function DeleteListModal({
  tag,
  group,
  onClose,
  onDeleted,
}: {
  tag?: LibraryTag;
  group?: LibraryTagGroup;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const invalidate = useInvalidatePlaces();
  const remove = useMutation({
    mutationFn: () => (tag ? api.tags.remove(tag.id) : api.tagGroups.remove(group!.id)),
    onSuccess: async () => {
      await invalidate();
      onDeleted(tag?.id ?? group!.id);
      onClose();
    },
  });
  const name = tag?.name ?? group?.name;
  return (
    <Modal opened onClose={onClose} title={`Delete “${name}”?`}>
      <Stack>
        {remove.error && <Alert color="red">{errorMessage(remove.error)}</Alert>}
        <Text size="sm">
          {tag
            ? `The list goes; its ${formatCount(tag.placeCount)} places stay (in their other lists, or in none). Maps stop showing it.`
            : "The group goes; its lists stay, without a group."}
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
