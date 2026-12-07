// Shared pieces for custom maps (docs/adr/0018-tracks-and-custom-maps.md): the custom maps query, cache
// invalidation after an edit, custom-map chips, and the custom map, place and note forms.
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
  type CustomMap,
  type CustomMapsResponse,
  MARKER_ICONS,
  type MarkerIcon,
  type NoteRow,
  type PlaceRow,
  TRACK_COLORS,
  tzOffsetMs,
} from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage, qk } from "../api";
import { useUser } from "../auth";
import { ICON_GLYPH } from "../map/markers";
import { PlaceDetails } from "./PlaceDetails";

export function useCustomMaps() {
  return useQuery({ queryKey: qk.customMaps, queryFn: () => api.customMaps() });
}

/** The owner's "My places" (where new places and notes go unless you pick another). */
export const myPlacesOf = (data: CustomMapsResponse | undefined): CustomMap | undefined =>
  data?.customMaps.find((m) => m.system === "my-places");

/** After any edit to custom maps or what's in them: lists, counts, and the map's GeoJSON. */
export function useInvalidatePlaces() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [
        qk.customMaps,
        ["custom-map"],
        ["places"],
        ["place-list"],
        ["note-list"],
        ["feature-list"],
        ["place-detail"],
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
}

/** "Folder ▸ Custom map", or just the custom map's name. */
export const mapLabel = (t: Pick<CustomMap, "name" | "groupName">) =>
  t.groupName ? `${t.groupName} ▸ ${t.name}` : t.name;

export const mapOptions = (data: CustomMapsResponse | undefined) =>
  (data?.customMaps ?? []).map((t) => ({ value: t.id, label: mapLabel(t) }));

/** A custom map as a small chip: its colour and marker, then its name; optional ✕ to take something out. */
export function MapChip({ tag, onRemove }: { tag: CustomMap; onRemove?: () => void }) {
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

/** Create a custom map, or rename / describe / recolour / move one to another folder. */
export function CustomMapModal({
  tag,
  defaultGroupId,
  onClose,
}: {
  tag?: CustomMap;
  defaultGroupId?: string | null;
  onClose: (created?: CustomMap) => void;
}) {
  const maps = useCustomMaps();
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(tag?.name ?? "");
  const [description, setDescription] = useState(tag?.description ?? "");
  const [groupId, setGroupId] = useState<string | null>(tag?.groupId ?? defaultGroupId ?? null);
  const [color, setColor] = useState(tag?.color ?? "");
  const [icon, setIcon] = useState<MarkerIcon | "">(tag?.icon ?? "");
  const save = useMutation({
    mutationFn: () => {
      const b = {
        name: name.trim(),
        description: description.trim() || null,
        groupId,
        color: color || null,
        icon: icon || null,
      };
      return tag ? api.tags.update(tag.id, b) : api.tags.create(b);
    },
    onSuccess: async (t) => {
      await invalidate();
      onClose(tag ? undefined : t);
    },
  });
  return (
    <Modal opened onClose={() => onClose()} title={tag ? "Edit custom map" : "New custom map"}>
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} data-autofocus />
        <Textarea
          label="Description"
          autosize
          minRows={2}
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
        <Select
          label="Folder"
          placeholder="No folder"
          clearable
          data={(maps.data?.folders ?? []).map((g) => ({ value: g.id, label: g.name }))}
          value={groupId}
          onChange={setGroupId}
        />
        <ColorInput
          label="Colour"
          description="For everything in it that doesn't have its own colour"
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
            value={icon || "dot"}
            onChange={(v) => setIcon(v === "dot" ? "" : (v as MarkerIcon))}
            data={MARKER_ICONS.map((i) => ({ value: i, label: ICON_GLYPH[i] }))}
          />
          <Text size="xs" c="dimmed">
            Size, opacity and line width: Style… in the custom map&apos;s menu.
          </Text>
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

/** The custom maps a new place or note goes in: My places unless you pick others. */
function useNewTagIds(): [string[], (ids: string[]) => void, CustomMapsResponse | undefined] {
  const maps = useCustomMaps();
  const [picked, setPicked] = useState<string[] | null>(null);
  const mine = myPlacesOf(maps.data);
  return [picked ?? (mine ? [mine.id] : []), setPicked, maps.data];
}

/** Edit a place, or create one at a spot (from the map). Custom maps are set when creating. */
export function PlaceModal({
  place,
  at,
  onClose,
}: {
  place?: PlaceRow;
  at?: { lat: number; lon: number };
  onClose: (saved?: PlaceRow) => void;
}) {
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(place?.name ?? "");
  const [notes, setNotes] = useState(place?.notes ?? "");
  const [tagIds, setTagIds, maps] = useNewTagIds();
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
            label="Custom maps"
            placeholder="My places"
            searchable
            data={mapOptions(maps)}
            value={tagIds}
            onChange={setTagIds}
          />
        )}
        {place && place.updatedAt > 0 && (
          <PlaceDetails id={place.id} source={place.source} ts={place.ts} createdAt={place.createdAt} />
        )}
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

/** "YYYY-MM-DDTHH:mm" in a timezone, for a datetime-local input. */
export function toLocalInput(ms: number, tz: string): string {
  return new Date(ms + tzOffsetMs(ms, tz)).toISOString().slice(0, 16);
}

/** The instant a datetime-local value means in a timezone. */
export function fromLocalInput(v: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  const guess = wall - tzOffsetMs(wall, tz);
  return wall - tzOffsetMs(guess, tz);
}

/** Edit a note, or write one at a spot (from the map). Custom maps are set when creating. */
export function NoteModal({
  note,
  at,
  onClose,
}: {
  note?: NoteRow;
  at?: { lat: number; lon: number };
  onClose: (saved?: NoteRow) => void;
}) {
  const tz = useUser().timezone;
  const invalidate = useInvalidatePlaces();
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [when, setWhen] = useState(() => toLocalInput(note?.ts ?? Date.now(), tz));
  const [tagIds, setTagIds, maps] = useNewTagIds();
  const ts = fromLocalInput(when, tz);
  const save = useMutation({
    mutationFn: () => {
      const b = { title: title.trim() || null, body: body.trim() || null, ts: ts ?? undefined };
      return note ? api.notes.update(note.id, b) : api.notes.create({ ...b, ...at!, tagIds });
    },
    onSuccess: async (n) => {
      await invalidate();
      onClose(n);
    },
  });
  return (
    <Modal opened onClose={() => onClose()} title={note ? "Edit note" : "New note"}>
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} data-autofocus />
        <Textarea label="Note" autosize minRows={3} value={body} onChange={(e) => setBody(e.currentTarget.value)} />
        <TextInput
          label="When"
          description={`Your time zone (${tz})`}
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.currentTarget.value)}
          error={ts === null ? "Pick a date and time" : undefined}
        />
        {!note && (
          <MultiSelect
            label="Custom maps"
            placeholder="My places"
            searchable
            data={mapOptions(maps)}
            value={tagIds}
            onChange={setTagIds}
          />
        )}
        {at && (
          <Text size="xs" c="dimmed">
            {at.lat.toFixed(5)}, {at.lon.toFixed(5)}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            disabled={(!title.trim() && !body.trim()) || ts === null}
            onClick={() => save.mutate()}>
            {note ? "Save" : "Add note"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
