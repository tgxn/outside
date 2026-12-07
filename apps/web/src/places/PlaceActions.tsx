// Actions in a place's map popup: its lists (✕ to take it out), "Add to list", edit and delete.
import { Button, Group, Menu, ScrollArea, Stack, Text } from "@mantine/core";
import type { PlaceRow } from "@outside/shared";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, notifyError } from "../api";
import { ListChip, listLabel, PlaceModal, useInvalidatePlaces, useLibrary } from "./common";
import { PlaceDetails } from "./PlaceDetails";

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

export function PlaceActions({
  props,
  lon,
  lat,
  onDone,
}: {
  props: Record<string, unknown>;
  lon: number;
  lat: number;
  /** Called when the place was deleted (close the popup). */
  onDone: () => void;
}) {
  const id = String(props.id);
  const lib = useLibrary();
  const invalidate = useInvalidatePlaces();
  // Updated here straight away; the map's data catches up when it refetches.
  const [tagIds, setTagIds] = useState(() => idsOf(props.tagIds));
  const [editing, setEditing] = useState(false);
  const tags = lib.data?.tags ?? [];
  const mine = tags.filter((t) => tagIds.includes(t.id));
  const others = tags.filter((t) => !tagIds.includes(t.id));

  const setTags = useMutation({
    mutationFn: (b: { add?: string[]; remove?: string[] }) => api.managePlaces.setTags({ placeIds: [id], ...b }),
    onMutate: (b) => setTagIds((cur) => [...cur.filter((t) => !b.remove?.includes(t)), ...(b.add ?? [])]),
    onSuccess: () => void invalidate(),
    onError: (err) => {
      setTagIds(idsOf(props.tagIds));
      notifyError(err, "Couldn't change the place's lists");
    },
  });
  const remove = useMutation({
    mutationFn: () => api.managePlaces.remove(id),
    onSuccess: async () => {
      await invalidate();
      onDone();
    },
    onError: (err) => notifyError(err, "Couldn't delete the place"),
  });

  const asRow: PlaceRow = {
    id,
    name: String(props.name ?? ""),
    notes: typeof props.description === "string" ? props.description : null,
    lat,
    lon,
    source: String(props.source ?? "manual"),
    tagIds,
    ts: typeof props.savedTs === "number" ? props.savedTs : null,
    updatedAt: 0,
  };

  return (
    <Stack gap={6} mt={6}>
      {mine.length > 0 && (
        <Group gap={4}>
          {mine.map((t) => (
            <ListChip key={t.id} tag={t} onRemove={() => setTags.mutate({ remove: [t.id] })} />
          ))}
        </Group>
      )}
      <Group gap={4}>
        <Menu position="bottom-start" withinPortal>
          <Menu.Target>
            <Button size="compact-xs" variant="light">
              Add to list ▾
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            <ScrollArea.Autosize mah={260}>
              {others.length === 0 && (
                <Text size="xs" c="dimmed" p="xs">
                  No other lists
                </Text>
              )}
              {others.map((t) => (
                <Menu.Item key={t.id} onClick={() => setTags.mutate({ add: [t.id] })}>
                  {listLabel(t)}
                </Menu.Item>
              ))}
            </ScrollArea.Autosize>
          </Menu.Dropdown>
        </Menu>
        <Button size="compact-xs" variant="subtle" onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button
          size="compact-xs"
          variant="subtle"
          color="red"
          loading={remove.isPending}
          onClick={() => window.confirm(`Delete “${asRow.name}”?`) && remove.mutate()}>
          Delete
        </Button>
      </Group>
      <PlaceDetails id={id} source={asRow.source} ts={asRow.ts} />
      {editing && <PlaceModal place={asRow} onClose={() => setEditing(false)} />}
    </Stack>
  );
}
