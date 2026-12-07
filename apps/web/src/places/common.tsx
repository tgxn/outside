// Shared pieces for places & lists (docs/16-maps-and-library.md#places--lists): the library query,
// cache invalidation after an edit, list chips, and the list and place forms.
import {
  Alert,
  Badge,
  Button,
  CloseButton,
  ColorInput,
  Group,
  Modal,
  MultiSelect,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import {
  type LibraryResponse,
  type LibraryTag,
  MARKER_ICONS,
  type MarkerIcon,
  type PlaceRow,
  TRACK_COLORS,
} from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage, qk } from "../api";
import { ICON_GLYPH } from "../map/markers";
import { PlaceDetails } from "./PlaceDetails";

export function useLibrary() {
  return useQuery({ queryKey: qk.library, queryFn: () => api.library() });
}

/** After any place or list edit: the Places page, every map's places, list counts and map items. */
export function useInvalidatePlaces() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["places"] }),
      queryClient.invalidateQueries({ queryKey: ["place-list"] }),
      queryClient.invalidateQueries({ queryKey: qk.library }),
      queryClient.invalidateQueries({ queryKey: qk.maps }),
    ]);
}

/** "Group ▸ List", or just the list's name. */
export const listLabel = (t: Pick<LibraryTag, "name" | "groupName">) =>
  t.groupName ? `${t.groupName} ▸ ${t.name}` : t.name;

export const listOptions = (lib: LibraryResponse | undefined) =>
  (lib?.tags ?? []).map((t) => ({ value: t.id, label: listLabel(t) }));

/** A list as a small chip: its colour and marker, then its name; optional ✕ to take a place out. */
export function ListChip({ tag, onRemove }: { tag: LibraryTag; onRemove?: () => void }) {
  return (
    <Badge
      variant="light"
      color={tag.color ?? "gray"}
      radius="sm"
      tt="none"
      fw={500}
      leftSection={tag.icon ? ICON_GLYPH[tag.icon] : undefined}
      rightSection={
        onRemove ? <CloseButton size="xs" aria-label={`Remove from ${tag.name}`} onClick={onRemove} /> : undefined
      }>
      {tag.name}
    </Badge>
  );
}

/** Create a list, or rename / recolour / re-group one. */
export function ListModal({
  tag,
  defaultGroupId,
  onClose,
}: {
  tag?: LibraryTag;
  defaultGroupId?: string | null;
  onClose: (created?: LibraryTag) => void;
}) {
  const lib = useLibrary();
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(tag?.name ?? "");
  const [groupId, setGroupId] = useState<string | null>(tag?.groupId ?? defaultGroupId ?? null);
  const [color, setColor] = useState(tag?.color ?? "");
  const [icon, setIcon] = useState<MarkerIcon | "">(tag?.icon ?? "");
  const save = useMutation({
    mutationFn: () => {
      const b = { name: name.trim(), groupId, color: color || null, icon: icon || null };
      return tag ? api.tags.update(tag.id, b) : api.tags.create(b);
    },
    onSuccess: async (t) => {
      await invalidate();
      onClose(tag ? undefined : t);
    },
  });
  return (
    <Modal opened onClose={() => onClose()} title={tag ? "Edit list" : "New list"}>
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Select
          label="Group"
          placeholder="No group"
          clearable
          data={(lib.data?.tagGroups ?? []).map((g) => ({ value: g.id, label: g.name }))}
          value={groupId}
          onChange={setGroupId}
        />
        <ColorInput
          label="Colour"
          description="Used for this list's places on maps, unless a map item sets its own"
          placeholder="Default"
          value={color}
          onChange={setColor}
          format="hex"
          swatches={[...TRACK_COLORS]}
        />
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Marker
          </Text>
          <SegmentedControl
            size="xs"
            value={icon || "auto"}
            onChange={(v) => setIcon(v === "auto" ? "" : (v as MarkerIcon))}
            data={[{ value: "auto", label: "Auto" }, ...MARKER_ICONS.map((i) => ({ value: i, label: ICON_GLYPH[i] }))]}
          />
        </Stack>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {tag ? "Save" : "Create"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Edit a place, or create one at a spot (from the map). Lists are set when creating. */
export function PlaceModal({
  place,
  at,
  onClose,
}: {
  place?: PlaceRow;
  at?: { lat: number; lon: number };
  onClose: (saved?: PlaceRow) => void;
}) {
  const lib = useLibrary();
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(place?.name ?? "");
  const [notes, setNotes] = useState(place?.notes ?? "");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const save = useMutation({
    mutationFn: () => {
      const b = { name: name.trim(), notes: notes.trim() || null };
      return place ? api.managePlaces.update(place.id, b) : api.managePlaces.create({ ...b, ...at!, tagIds });
    },
    onSuccess: async (p) => {
      await invalidate();
      onClose(p);
    },
  });
  return (
    <Modal opened onClose={() => onClose()} title={place ? "Edit place" : "New place"}>
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Textarea label="Notes" autosize minRows={2} value={notes} onChange={(e) => setNotes(e.currentTarget.value)} />
        {!place && (
          <MultiSelect
            label="Lists"
            placeholder="None"
            searchable
            data={listOptions(lib.data)}
            value={tagIds}
            onChange={setTagIds}
          />
        )}
        {place && place.updatedAt > 0 && <PlaceDetails id={place.id} source={place.source} ts={place.ts} />}
        {at && (
          <Text size="xs" c="dimmed">
            {at.lat.toFixed(5)}, {at.lon.toFixed(5)}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {place ? "Save" : "Add place"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
