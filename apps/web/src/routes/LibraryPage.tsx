// Library: your maps, and everything that can go on them (docs/16-maps-and-library.md#library).
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { ApiError, type AddMapItemRequest, type MapSummary } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, notifyError, qk } from "../api";
import { formatAgo } from "../format";
import { LibraryBrowser, type LibraryEntry } from "../library/LibraryBrowser";

export function LibraryPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const maps = useQuery({ queryKey: qk.maps, queryFn: () => api.maps.list() });
  const [naming, setNaming] = useState<{ map?: MapSummary; withItem?: AddMapItemRequest } | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<MapSummary | null>(null);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.maps });
    void queryClient.invalidateQueries({ queryKey: qk.library });
  };

  const addTo = useMutation({
    mutationFn: ({ mapId, item }: { mapId: string; item: AddMapItemRequest; label: string; mapName: string }) =>
      api.maps.addItem(mapId, item),
    onSuccess: (_r, v) => {
      notifications.show({ message: `Added “${v.label}” to ${v.mapName}` });
      invalidate();
      void queryClient.invalidateQueries({ queryKey: qk.map(v.mapId) });
    },
    onError: (err, v) =>
      err instanceof ApiError && err.status === 409
        ? notifications.show({ message: `“${v.label}” is already on ${v.mapName}` })
        : notifyError(err),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (naming?.map) return api.maps.update(naming.map.id, { name });
      const m = await api.maps.create({ name });
      if (naming?.withItem) await api.maps.addItem(m.id, naming.withItem);
      return m;
    },
    onSuccess: (m) => {
      setNaming(null);
      invalidate();
      if (naming && !naming.map) navigate(`/map?map=${m.id}`);
    },
    onError: (err) => notifyError(err),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.maps.remove(id),
    onSuccess: () => {
      setDeleting(null);
      invalidate();
    },
    onError: (err) => notifyError(err),
  });

  const openNaming = (n: { map?: MapSummary; withItem?: AddMapItemRequest }, initial: string) => {
    setName(initial);
    setNaming(n);
  };

  const action = (e: LibraryEntry) => (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <Button size="compact-sm" variant="light">
          Add to map ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {maps.data?.items.map((m) => (
          <Menu.Item
            key={m.id}
            onClick={() => addTo.mutate({ mapId: m.id, item: e.item, label: e.name, mapName: m.name })}>
            {m.name}
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Item onClick={() => openNaming({ withItem: e.item }, e.name)}>New map with this…</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );

  return (
    <Stack maw={1100}>
      <Group justify="space-between">
        <Title order={2}>Library</Title>
        <Button onClick={() => openNaming({}, "")}>New map</Button>
      </Group>
      <Text c="dimmed" size="sm">
        A map is a collection you choose: tracks, layers, saved lists and places, each switchable on and off. The same
        list can be on several maps. Your personal map is where new places and notes go.
      </Text>

      <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }}>
        {maps.data?.items.map((m) => (
          <Paper key={m.id} withBorder p="sm">
            <Group justify="space-between" wrap="nowrap" align="flex-start">
              <div style={{ minWidth: 0 }}>
                <Group gap={6}>
                  <Text fw={700} truncate>
                    {m.name}
                  </Text>
                  {m.kind === "personal" && (
                    <Badge size="xs" variant="light">
                      personal
                    </Badge>
                  )}
                  {m.importId && (
                    <Badge size="xs" variant="outline" color="gray">
                      imported
                    </Badge>
                  )}
                </Group>
                <Text size="xs" c="dimmed">
                  {m.itemCount} {m.itemCount === 1 ? "item" : "items"} · updated {formatAgo(m.updatedAt)}
                </Text>
              </div>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon variant="subtle" aria-label={`${m.name} options`}>
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => openNaming({ map: m }, m.name)}>Rename</Menu.Item>
                  {m.kind !== "personal" && (
                    <Menu.Item color="red" onClick={() => setDeleting(m)}>
                      Delete map
                    </Menu.Item>
                  )}
                </Menu.Dropdown>
              </Menu>
            </Group>
            <Button mt="sm" size="xs" variant="light" component={Link} to={`/map?map=${m.id}`}>
              Open
            </Button>
          </Paper>
        ))}
      </SimpleGrid>

      <LibraryBrowser action={action} />

      <Modal opened={naming !== null} onClose={() => setNaming(null)} title={naming?.map ? "Rename map" : "New map"}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save.mutate();
          }}>
          <Stack>
            <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} autoFocus required />
            <Group justify="end">
              <Button type="submit" loading={save.isPending}>
                {naming?.map ? "Save" : "Create"}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>

      <Modal opened={deleting !== null} onClose={() => setDeleting(null)} title="Delete this map?">
        <Stack>
          <Text size="sm">
            Only the map “{deleting?.name}” is deleted. Its tracks, layers and places stay in your library.
          </Text>
          <Group justify="end">
            <Button variant="default" onClick={() => setDeleting(null)}>
              Keep it
            </Button>
            <Button color="red" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting.id)}>
              Delete map
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
