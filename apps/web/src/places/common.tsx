// Shared pieces for collections (docs/adr/0018-tracks-and-collections.md): the collections query, cache
// invalidation after an edit, collection chips, and the collection, place and note forms.
import {
  Alert,
  Badge,
  Button,
  CloseButton,
  ColorInput,
  Group,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
  ThemeIcon,
} from "@mantine/core";
import {
  type Collection,
  type CollectionsResponse,
  type MarkerIcon,
  type NoteRow,
  type PlaceRow,
  TRACK_COLORS,
  tzOffsetMs,
} from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, errorMessage, qk } from "../api";
import { useUser } from "../auth";
import { NoteIcon, PinIcon } from "../icons";
import { IconPicker } from "../map/IconPicker";
import { MarkerBadge } from "../map/markerIcons";
import { PlaceDetails } from "./PlaceDetails";

export function useCollections() {
  return useQuery({ queryKey: qk.collections, queryFn: () => api.collections.list() });
}

/** The owner's "My places" (where new places and notes go unless you pick another). */
export const myPlacesOf = (data: CollectionsResponse | undefined): Collection | undefined =>
  data?.collections.find((m) => m.system === "my-places");

/** After any edit to collections or what's in them: lists, counts, and the map's GeoJSON. */
export function useInvalidatePlaces() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [
        qk.collections,
        ["collection"],
        ["places"],
        ["place-list"],
        ["note-list"],
        ["feature-list"],
        ["place-detail"],
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
}

/** "Folder ▸ Collection", or just the collection's name. */
export const collectionLabel = (t: Pick<Collection, "name" | "folderName">) =>
  t.folderName ? `${t.folderName} ▸ ${t.name}` : t.name;

export const collectionOptions = (data: CollectionsResponse | undefined) =>
  (data?.collections ?? []).map((t) => ({ value: t.id, label: collectionLabel(t) }));

/** A collection as a small chip: its colour and marker, then its name; optional ✕ to take something out. */
export function CollectionChip({ tag, onRemove }: { tag: Collection; onRemove?: () => void }) {
  return (
    <Badge
      variant="light"
      color={tag.color ?? "gray"}
      radius="sm"
      tt="none"
      fw={500}
      leftSection={tag.icon ? <MarkerBadge icon={tag.icon} color={tag.color ?? "#868e96"} size={14} /> : undefined}
      rightSection={
        onRemove ? <CloseButton size="xs" aria-label={`Remove from ${tag.name}`} onClick={onRemove} /> : undefined
      }>
      {tag.name}
    </Badge>
  );
}

/** Create a collection, or rename / describe / recolour / move one to another folder. */
export function CollectionModal({
  tag,
  defaultFolderId,
  onClose,
}: {
  tag?: Collection;
  defaultFolderId?: string | null;
  onClose: (created?: Collection) => void;
}) {
  const maps = useCollections();
  const invalidate = useInvalidatePlaces();
  const [name, setName] = useState(tag?.name ?? "");
  const [description, setDescription] = useState(tag?.description ?? "");
  const [folderId, setFolderId] = useState<string | null>(tag?.folderId ?? defaultFolderId ?? null);
  const [color, setColor] = useState(tag?.color ?? "");
  const [icon, setIcon] = useState<MarkerIcon | "">(tag?.icon ?? "");
  const save = useMutation({
    mutationFn: () => {
      const b = {
        name: name.trim(),
        description: description.trim() || null,
        folderId,
        color: color || null,
        icon: icon || null,
      };
      return tag ? api.collections.update(tag.id, b) : api.collections.create(b);
    },
    onSuccess: async (t) => {
      await invalidate();
      onClose(tag ? undefined : t);
    },
  });
  return (
    <Modal opened onClose={() => onClose()} title={tag ? "Edit collection" : "New collection"}>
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
          value={folderId}
          onChange={setFolderId}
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
          <IconPicker
            value={icon || null}
            onChange={(v) => setIcon(v === "dot" || v === null ? "" : v)}
            color={color || "#868e96"}
          />
          <Text size="xs" c="dimmed">
            Size, opacity and line width: Style… in the collection&apos;s menu.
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

/** The collections a new place or note goes in: My places unless you pick others. */
function useNewCollectionIds(): [string[], (ids: string[]) => void, CollectionsResponse | undefined] {
  const maps = useCollections();
  const [picked, setPicked] = useState<string[] | null>(null);
  const mine = myPlacesOf(maps.data);
  return [picked ?? (mine ? [mine.id] : []), setPicked, maps.data];
}

/** A dialog's title: an icon, what it is, and (for a new one) where. */
function DialogTitle({ icon, title, at }: { icon: ReactNode; title: string; at?: { lat: number; lon: number } }) {
  return (
    <Group gap={10} wrap="nowrap">
      <ThemeIcon variant="light" size="lg" radius="md">
        {icon}
      </ThemeIcon>
      <Stack gap={0}>
        <Text fw={600}>{title}</Text>
        {at && (
          <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
            {at.lat.toFixed(5)}, {at.lon.toFixed(5)}
          </Text>
        )}
      </Stack>
    </Group>
  );
}

/** Which collections a new place or note goes in, each shown with its colour and marker. */
function CollectionSelect({
  value,
  onChange,
  data,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  data: CollectionsResponse | undefined;
}) {
  const byId = new Map((data?.collections ?? []).map((c) => [c.id, c]));
  return (
    <MultiSelect
      label="Collections"
      description="Where it goes (My places if you clear them all)"
      placeholder={value.length ? undefined : "My places"}
      searchable
      data={collectionOptions(data)}
      value={value}
      onChange={onChange}
      renderOption={({ option }) => {
        const c = byId.get(option.value);
        return (
          <Group gap={8} wrap="nowrap">
            <MarkerBadge icon={c?.icon ?? "dot"} color={c?.color ?? "#868e96"} size={16} />
            <Text size="sm">{option.label}</Text>
          </Group>
        );
      }}
    />
  );
}

/** Edit a place, or create one at a spot (from the map). Collections are set when creating. */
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
  const [collectionIds, setCollectionIds, maps] = useNewCollectionIds();
  const save = useMutation({
    mutationFn: () => {
      const b = { name: name.trim(), notes: notes.trim() || null };
      return place ? api.places.update(place.id, b) : api.places.create({ ...b, ...at!, collectionIds });
    },
    onSuccess: async (p) => {
      await invalidate();
      onClose(p);
    },
  });
  return (
    <Modal
      opened
      onClose={() => onClose()}
      title={<DialogTitle icon={<PinIcon size={18} />} title={place ? "Edit place" : "Add a place"} at={at} />}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}>
        <Stack>
          {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
          <TextInput
            label="Name"
            placeholder="What is this place?"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            data-autofocus
          />
          <Textarea
            label="Notes"
            autosize
            minRows={2}
            value={notes}
            onChange={(e) => setNotes(e.currentTarget.value)}
          />
          {!place && <CollectionSelect value={collectionIds} onChange={setCollectionIds} data={maps} />}
          {place && place.updatedAt > 0 && (
            <PlaceDetails id={place.id} source={place.source} ts={place.ts} createdAt={place.createdAt} />
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => onClose()}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>
              {place ? "Save" : "Add place"}
            </Button>
          </Group>
        </Stack>
      </form>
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

/** Edit a note, or write one at a spot (from the map). Collections are set when creating. */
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
  const [collectionIds, setCollectionIds, maps] = useNewCollectionIds();
  const ts = fromLocalInput(when, tz);
  const save = useMutation({
    mutationFn: () => {
      const b = { title: title.trim() || null, body: body.trim() || null, ts: ts ?? undefined };
      return note ? api.notes.update(note.id, b) : api.notes.create({ ...b, ...at!, collectionIds });
    },
    onSuccess: async (n) => {
      await invalidate();
      onClose(n);
    },
  });
  return (
    <Modal
      opened
      onClose={() => onClose()}
      title={<DialogTitle icon={<NoteIcon size={18} />} title={note ? "Edit note" : "Add a note"} at={at} />}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if ((title.trim() || body.trim()) && ts !== null) save.mutate();
        }}>
        <Stack>
          {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
          <TextInput
            label="Title"
            placeholder="Optional"
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
            data-autofocus
          />
          <Textarea label="Note" autosize minRows={3} value={body} onChange={(e) => setBody(e.currentTarget.value)} />
          <TextInput
            label="When"
            description={`Your time zone (${tz})`}
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.currentTarget.value)}
            error={ts === null ? "Pick a date and time" : undefined}
          />
          {!note && <CollectionSelect value={collectionIds} onChange={setCollectionIds} data={maps} />}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => onClose()}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} disabled={(!title.trim() && !body.trim()) || ts === null}>
              {note ? "Save" : "Add note"}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
