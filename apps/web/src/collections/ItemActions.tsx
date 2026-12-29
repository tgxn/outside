// Actions in the map popup of a collection's place, note, line or area: the collections it's in (✕ to
// take it out), "Add to" or "Move to", its own style, edit and delete, and when it's from.
import { Button, Group, Menu, ScrollArea, Stack, Text } from "@mantine/core";
import type { Collection, ItemStyle, NoteRow, PlaceRow } from "@outside/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, notifyError } from "../api";
import { useUser } from "../auth/session";
import { formatDateTime } from "../lib/format";
import { StyleModal } from "./StyleModal";
import { CollectionChip, collectionLabel, NoteModal, PlaceModal } from "./common";
import { PlaceDetails } from "./PlaceDetails";
import { useCollections, useInvalidateCollections } from "../queries";

/** MapLibre hands array properties back as JSON strings. */
function idsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  if (typeof v === "string") {
    try {
      return idsOf(JSON.parse(v));
    } catch {
      return [];
    }
  }
  return [];
}

/** An item's own style, from the properties the map draws with. */
function styleOf(props: Record<string, unknown>): ItemStyle | null {
  const s: ItemStyle = {};
  if (typeof props.styleColor === "string") s.color = props.styleColor;
  if (typeof props.styleIcon === "string") s.icon = props.styleIcon as ItemStyle["icon"];
  if (typeof props.styleSize === "number") s.size = props.styleSize;
  if (typeof props.styleOpacity === "number") s.opacity = props.styleOpacity;
  if (typeof props.styleWidth === "number") s.width = props.styleWidth;
  return Object.keys(s).length ? s : null;
}

const num = (v: unknown) => (typeof v === "number" ? v : null);
const strOrNull = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

/** Menu of collections to pick one from. */
function CollectionMenu({
  label,
  collections,
  onPick,
}: {
  label: string;
  collections: Collection[];
  onPick: (m: Collection) => void;
}) {
  return (
    <Menu position="bottom-start" withinPortal>
      <Menu.Target>
        <Button size="compact-xs" variant="light">
          {label} ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <ScrollArea.Autosize mah={260}>
          {collections.length === 0 && (
            <Text size="xs" c="dimmed" p="xs">
              No other collections
            </Text>
          )}
          {collections.map((t) => (
            <Menu.Item key={t.id} onClick={() => onPick(t)}>
              {collectionLabel(t)}
            </Menu.Item>
          ))}
        </ScrollArea.Autosize>
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * Add a place or note to collections, or take it out of one. It can only be taken out of a collection
 * while it's in another too: out of its only one it would vanish from every map (delete it instead).
 */
function CollectionsMenu({
  mine,
  others,
  onAdd,
  onRemove,
}: {
  mine: Collection[];
  others: Collection[];
  onAdd: (m: Collection) => void;
  onRemove: (m: Collection) => void;
}) {
  return (
    <Menu position="bottom-start" withinPortal>
      <Menu.Target>
        <Button size="compact-xs" variant="light">
          Collections ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <ScrollArea.Autosize mah={300}>
          {/* Taking it out comes first (only while it's in another collection), then adding. */}
          {mine.length > 1 &&
            mine.map((t) => (
              <Menu.Item key={t.id} color="red" onClick={() => onRemove(t)}>
                Take out of {collectionLabel(t)}
              </Menu.Item>
            ))}
          {mine.length === 1 && (
            <Text size="xs" c="dimmed" px="sm" py={4} maw={260}>
              Only in “{mine[0]!.name}”, so it stays there. Delete it to remove it from the map.
            </Text>
          )}
          {mine.length > 0 && <Menu.Divider />}
          <Menu.Label>Add to</Menu.Label>
          {others.length === 0 && (
            <Text size="xs" c="dimmed" px="sm" pb={4}>
              It&apos;s in all your collections
            </Text>
          )}
          {others.map((t) => (
            <Menu.Item key={t.id} onClick={() => onAdd(t)}>
              {collectionLabel(t)}
            </Menu.Item>
          ))}
        </ScrollArea.Autosize>
      </Menu.Dropdown>
    </Menu>
  );
}

export function ItemActions({
  props,
  lon,
  lat,
  onDone,
}: {
  props: Record<string, unknown>;
  lon: number;
  lat: number;
  /** Called when the item was deleted or moved away (close the popup). */
  onDone: () => void;
}) {
  const tz = useUser().timezone;
  const id = String(props.id);
  const kind = props.kind as "place" | "note" | "feature";
  const collections = useCollections();
  const invalidate = useInvalidateCollections();
  // Updated here straight away; the map's data catches up when it refetches.
  const [collectionIds, setCollectionIds] = useState(() =>
    kind === "feature" ? [String(props.collectionId)] : idsOf(props.collectionIds),
  );
  const [editing, setEditing] = useState(false);
  const [styling, setStyling] = useState(false);
  const all = collections.data?.collections ?? [];
  const mine = all.filter((t) => collectionIds.includes(t.id));
  const others = all.filter((t) => !collectionIds.includes(t.id));

  const setTags = useMutation({
    mutationFn: (b: { add?: string[]; remove?: string[] }) =>
      kind === "note"
        ? api.notes.setCollections({ noteIds: [id], keepInOne: true, ...b })
        : api.places.setCollections({ placeIds: [id], keepInOne: true, ...b }),
    onMutate: (b) => setCollectionIds((cur) => [...cur.filter((t) => !b.remove?.includes(t)), ...(b.add ?? [])]),
    onSuccess: () => void invalidate(),
    onError: (err) => {
      setCollectionIds(idsOf(props.collectionIds));
      notifyError(err, "Couldn't change its collections");
    },
  });
  const move = useMutation({
    mutationFn: (to: string) => api.features.update(id, { collectionId: to }),
    onSuccess: async () => {
      await invalidate();
      onDone();
    },
    onError: (err) => notifyError(err, "Couldn't move it"),
  });
  const remove = useMutation({
    mutationFn: () =>
      kind === "place" ? api.places.remove(id) : kind === "note" ? api.notes.remove(id) : api.features.remove(id),
    onSuccess: async () => {
      await invalidate();
      onDone();
    },
    onError: (err) => notifyError(err, "Couldn't delete it"),
  });

  const name = String(props.name ?? (kind === "note" ? "Note" : kind === "place" ? "Place" : "Line or area"));
  const createdAt = num(props.createdAt);
  const style = styleOf(props);
  const placeRow: PlaceRow = {
    id,
    name,
    notes: strOrNull(props.description),
    lat,
    lon,
    source: String(props.source ?? "manual"),
    collectionIds,
    ts: num(props.ts),
    style,
    createdAt: createdAt ?? 0,
    updatedAt: 0,
  };
  const noteRow: NoteRow = {
    id,
    title: strOrNull(props.title),
    body: strOrNull(props.description),
    ts: num(props.ts) ?? Date.now(),
    lat,
    lon,
    placeId: null,
    collectionIds,
    style,
    createdAt: createdAt ?? 0,
    updatedAt: 0,
  };

  return (
    <Stack gap={6} mt={6}>
      {/* Which collections it's in; changed through the menu, never by a stray click on a chip. */}
      {mine.length > 0 && (
        <Group gap={4}>
          {mine.map((t) => (
            <CollectionChip key={t.id} collection={t} />
          ))}
        </Group>
      )}
      <Group gap={4}>
        {kind === "feature" ? (
          <CollectionMenu label="Move to" collections={others} onPick={(t) => move.mutate(t.id)} />
        ) : (
          <CollectionsMenu
            mine={mine}
            others={others}
            onAdd={(t) => setTags.mutate({ add: [t.id] })}
            onRemove={(t) => setTags.mutate({ remove: [t.id] })}
          />
        )}
        <Button size="compact-xs" variant="subtle" onClick={() => setStyling(true)}>
          Style…
        </Button>
        {kind !== "feature" && (
          <Button size="compact-xs" variant="subtle" onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
        <Button
          size="compact-xs"
          variant="subtle"
          color="red"
          loading={remove.isPending}
          onClick={() => window.confirm(`Delete “${name}”?`) && remove.mutate()}>
          Delete
        </Button>
      </Group>
      {kind === "place" && (
        <PlaceDetails id={id} source={placeRow.source} ts={placeRow.ts} createdAt={createdAt} defaultOpen />
      )}
      {kind !== "place" && createdAt !== null && (
        <Text size="xs" c="dimmed">
          Added {formatDateTime(createdAt, tz)}
        </Text>
      )}
      {editing && kind === "place" && <PlaceModal place={placeRow} onClose={() => setEditing(false)} />}
      {editing && kind === "note" && <NoteModal note={noteRow} onClose={() => setEditing(false)} />}
      {styling && (
        <StyleModal
          target={{
            kind: "items",
            title: `“${name}”`,
            ...(kind === "place" ? { places: [id] } : kind === "note" ? { notes: [id] } : { features: [id] }),
            style,
            collection: mine[0] ?? null,
          }}
          onClose={() => setStyling(false)}
        />
      )}
    </Stack>
  );
}
