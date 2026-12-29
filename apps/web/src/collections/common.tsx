// Shared pieces for collections (docs/adr/0018-tracks-and-collections.md): labels, collection chips, and
// the collection, place and note forms. The collections query and its refresh are in ../queries.ts.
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
} from "@outside/shared";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, errorMessage } from "../api";
import { useUser } from "../auth/session";
import { NoteIcon, PinIcon } from "../components/icons";
import { IconPicker } from "./IconPicker";
import { MarkerBadge } from "./markerIcons";
import { PlaceDetails } from "./PlaceDetails";
import { NEUTRAL_GREY } from "../lib/colors";
import { fromLocalInput, toLocalInput } from "../lib/days";
import { useCollections, useInvalidateCollections } from "../queries";

/** The owner's "My places" (where new places and notes go unless you pick another). */
export const myPlacesOf = (data: CollectionsResponse | undefined): Collection | undefined =>
  data?.collections.find((m) => m.system === "my-places");

/** "Folder ▸ Collection", or just the collection's name. */
export const collectionLabel = (t: Pick<Collection, "name" | "folderName">) =>
  t.folderName ? `${t.folderName} ▸ ${t.name}` : t.name;

const collectionOptions = (data: CollectionsResponse | undefined) =>
  (data?.collections ?? []).map((t) => ({ value: t.id, label: collectionLabel(t) }));

/** A collection as a small chip: its colour and marker, then its name; optional ✕ to take something out. */
export function CollectionChip({ collection, onRemove }: { collection: Collection; onRemove?: () => void }) {
  return (
    <Badge
      variant="light"
      color={collection.color ?? "gray"}
      radius="sm"
      tt="none"
      fw={500}
      leftSection={
        collection.icon ? (
          <MarkerBadge icon={collection.icon} color={collection.color ?? NEUTRAL_GREY} size={14} />
        ) : undefined
      }
      rightSection={
        onRemove ? (
          <CloseButton size="xs" aria-label={`Remove from ${collection.name}`} onClick={onRemove} />
        ) : undefined
      }>
      {collection.name}
    </Badge>
  );
}

/** Create a collection, or rename / describe / recolour / move one to another folder. */
export function CollectionModal({
  collection,
  defaultFolderId,
  onClose,
}: {
  collection?: Collection;
  defaultFolderId?: string | null;
  onClose: (created?: Collection) => void;
}) {
  const collections = useCollections();
  const invalidate = useInvalidateCollections();
  const [name, setName] = useState(collection?.name ?? "");
  const [description, setDescription] = useState(collection?.description ?? "");
  const [folderId, setFolderId] = useState<string | null>(collection?.folderId ?? defaultFolderId ?? null);
  const [color, setColor] = useState(collection?.color ?? "");
  const [icon, setIcon] = useState<MarkerIcon | "">(collection?.icon ?? "");
  const save = useMutation({
    mutationFn: () => {
      const b = {
        name: name.trim(),
        description: description.trim() || null,
        folderId,
        color: color || null,
        icon: icon || null,
      };
      return collection ? api.collections.update(collection.id, b) : api.collections.create(b);
    },
    onSuccess: async (t) => {
      await invalidate();
      onClose(collection ? undefined : t);
    },
  });
  return (
    <Modal opened onClose={() => onClose()} title={collection ? "Edit collection" : "New collection"}>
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
          data={(collections.data?.folders ?? []).map((g) => ({ value: g.id, label: g.name }))}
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
            color={color || NEUTRAL_GREY}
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
            {collection ? "Save" : "Create"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** The collections a new place or note goes in: My places unless you pick others. */
function useNewCollectionIds(): [string[], (ids: string[]) => void, CollectionsResponse | undefined] {
  const collections = useCollections();
  const [picked, setPicked] = useState<string[] | null>(null);
  const mine = myPlacesOf(collections.data);
  return [picked ?? (mine ? [mine.id] : []), setPicked, collections.data];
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
            <MarkerBadge icon={c?.icon ?? "dot"} color={c?.color ?? NEUTRAL_GREY} size={16} />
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
  const invalidate = useInvalidateCollections();
  const [name, setName] = useState(place?.name ?? "");
  const [notes, setNotes] = useState(place?.notes ?? "");
  const [collectionIds, setCollectionIds, collections] = useNewCollectionIds();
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
          {!place && <CollectionSelect value={collectionIds} onChange={setCollectionIds} data={collections} />}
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
  const invalidate = useInvalidateCollections();
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [when, setWhen] = useState(() => toLocalInput(note?.ts ?? Date.now(), tz));
  const [collectionIds, setCollectionIds, collections] = useNewCollectionIds();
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
          {!note && <CollectionSelect value={collectionIds} onChange={setCollectionIds} data={collections} />}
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
