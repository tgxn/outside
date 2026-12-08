import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  ColorInput,
  ColorSwatch,
  Divider,
  Group,
  Modal,
  Paper,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { PRESETS_INFO } from "@outside/pipeline";
import { pickTrackColor, TRACK_COLORS, type Device, type Track } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { api, errorMessage, notifyError, qk } from "../api";
import { useUser } from "../auth";
import { formatCount, formatMonthRange } from "../format";
import { TrackContentsDrawer } from "./TrackContents";

const PRESET_LABEL = new Map(PRESETS_INFO.map((p) => [p.id as string, p.label]));

export function TracksPage() {
  const user = useUser();
  const queryClient = useQueryClient();
  const tracks = useQuery({ queryKey: qk.tracks, queryFn: () => api.tracks.list() });
  const devices = useQuery({ queryKey: qk.devices, queryFn: () => api.devices.list() });
  const [editing, setEditing] = useState<Track | null>(null);
  const [deleting, setDeleting] = useState<Track | null>(null);
  const [viewing, setViewing] = useState<Track | null>(null);
  const deviceOf = (t: Track) => devices.data?.items.find((d) => d.id === t.deviceId);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.tracks });
    void queryClient.invalidateQueries({ queryKey: qk.devices });
  };

  // Your tracks that share a colour with an older one get the next unused palette colour.
  const recolor = useMemo(() => {
    const own = (tracks.data?.items ?? []).filter((t) => t.access === "owner");
    const seen = new Set<string>();
    const dupes: Track[] = [];
    for (const t of own) {
      const c = t.color.toLowerCase();
      if (seen.has(c)) dupes.push(t);
      else seen.add(c);
    }
    const used = [...seen];
    return dupes.map((t) => {
      const color = pickTrackColor(used);
      used.push(color);
      return { track: t, color };
    });
  }, [tracks.data]);
  const fixColors = useMutation({
    mutationFn: async () => {
      for (const r of recolor) await api.tracks.update(r.track.id, { color: r.color });
    },
    onSuccess: invalidate,
    onError: (err) => notifyError(err, "Couldn't change colours"),
  });

  return (
    <Stack maw={1100}>
      <Title order={2}>Tracks</Title>
      <Text c="dimmed" size="sm">
        Every device records into its own track; imports create tracks too. Raw points are kept as received; each track
        is cleaned into a processed version (tune it under Processing). Tracks, not devices, are what you share with
        other people. Click a track to see what's in it. Export saves a track as one file that the Imports page of any
        Outside server can read back.
      </Text>
      {recolor.length > 0 && (
        <Alert color="blue" variant="light">
          <Group justify="space-between">
            <Text size="sm">
              {recolor.length} of your tracks share a colour with another, so they look the same on the map.
            </Text>
            <Button size="xs" loading={fixColors.isPending} onClick={() => fixColors.mutate()}>
              Give each track its own colour
            </Button>
          </Group>
        </Alert>
      )}

      <Paper withBorder>
        <Table striped highlightOnHover verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Track</Table.Th>
              <Table.Th>Source</Table.Th>
              <Table.Th ta="right">Points</Table.Th>
              <Table.Th>Recorded</Table.Th>
              <Table.Th>Processing</Table.Th>
              <Table.Th>Access</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {tracks.data?.items.map((t) => (
              <Table.Tr key={t.id}>
                <Table.Td>
                  <Group gap="xs" wrap="nowrap">
                    <ColorSwatch color={t.color} size={14} style={{ flexShrink: 0 }} />
                    <Anchor component="button" fw={600} c="inherit" ta="left" onClick={() => setViewing(t)}>
                      {t.name}
                    </Anchor>
                  </Group>
                </Table.Td>
                <Table.Td>
                  <SourceLabel track={t} device={deviceOf(t)} />
                </Table.Td>
                <Table.Td ta="right">{formatCount(t.pointCount)}</Table.Td>
                <Table.Td style={{ whiteSpace: "nowrap" }}>
                  {t.firstTs && t.lastTs ? formatMonthRange(t.firstTs, t.lastTs, user.timezone) : "–"}
                </Table.Td>
                <Table.Td style={{ whiteSpace: "nowrap" }}>
                  <Text size="sm">{PRESET_LABEL.get(t.processing.preset) ?? t.processing.preset}</Text>
                  {t.processing.custom && (
                    <Text size="xs" c="dimmed">
                      custom
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Badge
                    variant="light"
                    color={t.access === "owner" ? "orange" : "blue"}
                    style={{ minWidth: "max-content" }}>
                    {t.access === "owner" ? "owner" : `shared · ${t.access}`}
                  </Badge>
                </Table.Td>
                <Table.Td>
                  <Group gap="xs" justify="flex-end" wrap="nowrap">
                    {t.access !== "read" && t.pointCount > 0 && (
                      <Button size="xs" variant="default" component={Link} to={`/tracks/${t.id}/processing`}>
                        Processing
                      </Button>
                    )}
                    {t.access !== "read" && (
                      <Button size="xs" variant="default" onClick={() => setEditing(t)}>
                        {t.access === "owner" ? "Edit & share" : "Edit"}
                      </Button>
                    )}
                    {t.access === "owner" && (
                      <Button
                        size="xs"
                        variant="default"
                        component="a"
                        href={api.tracks.exportUrl(t.id)}
                        download
                        title="Download this track as a file you can import on another Outside server">
                        Export
                      </Button>
                    )}
                    {t.access === "owner" && (
                      <Button size="xs" variant="subtle" color="red" onClick={() => setDeleting(t)}>
                        Delete
                      </Button>
                    )}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {tracks.data?.items.length === 0 && (
          <Text p="md" c="dimmed">
            No tracks yet. Add a device on the Devices page and its track appears here.
          </Text>
        )}
      </Paper>

      {viewing && <TrackContentsDrawer track={viewing} onClose={() => setViewing(null)} />}
      {editing && <EditTrack track={editing} onClose={() => setEditing(null)} onSaved={invalidate} />}
      {deleting && (
        <DeleteTrack
          track={deleting}
          device={deviceOf(deleting)}
          onClose={() => setDeleting(null)}
          onDeleted={invalidate}
        />
      )}
    </Stack>
  );
}

function SourceLabel({ track, device }: { track: Track; device: Device | undefined }) {
  if (track.deviceId) {
    return (
      <Badge variant="light" color="green" style={{ minWidth: "max-content" }}>
        device{device ? ` · ${device.state}` : ""}
      </Badge>
    );
  }
  return (
    <Badge variant="light" color="gray">
      {track.sourceType}
    </Badge>
  );
}

function EditTrack({ track, onClose, onSaved }: { track: Track; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(track.name);
  const [color, setColor] = useState(track.color);
  const save = useMutation({
    mutationFn: () => api.tracks.update(track.id, { name: name.trim(), color }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title="Edit track" size="lg">
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput
          label="Name"
          description={track.deviceId ? "Also renames the device that records into this track" : undefined}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <ColorInput label="Colour" value={color} onChange={setColor} format="hex" swatches={[...TRACK_COLORS]} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </Group>
        {track.access === "owner" && (
          <>
            <Divider label="Sharing" labelPosition="left" mt="sm" />
            <Sharing trackId={track.id} />
          </>
        )}
      </Stack>
    </Modal>
  );
}

/** Share a track with other users (read: view only; write: can rename/recolour). Owner only. */
function Sharing({ trackId }: { trackId: string }) {
  const queryClient = useQueryClient();
  const accessKey = ["track-access", trackId];
  const access = useQuery({ queryKey: accessKey, queryFn: () => api.tracks.access(trackId) });
  const directory = useQuery({ queryKey: ["user-directory"], queryFn: () => api.users.directory() });
  const [userId, setUserId] = useState<string | null>(null);
  const [level, setLevel] = useState<"read" | "write">("read");

  const set = useMutation({
    mutationFn: (v: { userId: string; access: "read" | "write" | null }) =>
      api.tracks.setAccess(trackId, v.userId, v.access),
    onSuccess: () => {
      setUserId(null);
      void queryClient.invalidateQueries({ queryKey: accessKey });
    },
    onError: (e) => notifyError(e, "Couldn't update sharing"),
  });

  const sharedIds = new Set(access.data?.items.map((a) => a.userId));
  const candidates = (directory.data?.items ?? []).filter((u) => !sharedIds.has(u.id));

  return (
    <Stack gap="xs">
      {access.data?.items.length === 0 && (
        <Text size="sm" c="dimmed">
          Not shared with anyone.
        </Text>
      )}
      {access.data?.items.map((a) => (
        <Group key={a.userId} justify="space-between">
          <Text size="sm" fw={600}>
            {a.username}
          </Text>
          <Group gap="xs">
            <Select
              size="xs"
              w={110}
              data={[
                { value: "read", label: "can view" },
                { value: "write", label: "can edit" },
              ]}
              value={a.access}
              allowDeselect={false}
              onChange={(v) => v && v !== a.access && set.mutate({ userId: a.userId, access: v as "read" | "write" })}
            />
            <ActionIcon
              variant="subtle"
              color="red"
              aria-label={`Stop sharing with ${a.username}`}
              onClick={() => set.mutate({ userId: a.userId, access: null })}>
              ✕
            </ActionIcon>
          </Group>
        </Group>
      ))}
      <Group align="flex-end" gap="xs" mt="xs">
        <Select
          flex={1}
          size="xs"
          label="Share with"
          placeholder={candidates.length ? "Choose a user" : "No other users"}
          data={candidates.map((u) => ({
            value: u.id,
            label: u.displayName ? `${u.displayName} (${u.username})` : u.username,
          }))}
          value={userId}
          onChange={setUserId}
          searchable
        />
        <Select
          size="xs"
          w={110}
          data={[
            { value: "read", label: "can view" },
            { value: "write", label: "can edit" },
          ]}
          value={level}
          allowDeselect={false}
          onChange={(v) => v && setLevel(v as "read" | "write")}
        />
        <Button
          size="xs"
          disabled={!userId}
          loading={set.isPending}
          onClick={() => userId && set.mutate({ userId, access: level })}>
          Share
        </Button>
      </Group>
    </Stack>
  );
}

function DeleteTrack(props: { track: Track; device: Device | undefined; onClose: () => void; onDeleted: () => void }) {
  const { track, device, onClose, onDeleted } = props;
  const [confirm, setConfirm] = useState("");
  const del = useMutation({
    mutationFn: () => api.tracks.remove(track.id, confirm),
    onSuccess: () => {
      onDeleted();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={`Delete “${track.name}”?`}>
      <Stack>
        <Text size="sm">
          This permanently deletes the track and all {formatCount(track.pointCount)} of its raw points.
          {track.deviceId &&
            ` Its device${device ? ` “${device.name}”` : ""} is removed too, and that phone stops uploading.`}{" "}
          Type the track name to confirm.
        </Text>
        {del.error && <Alert color="red">{errorMessage(del.error)}</Alert>}
        <TextInput value={confirm} onChange={(e) => setConfirm(e.currentTarget.value)} placeholder={track.name} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" disabled={confirm !== track.name} loading={del.isPending} onClick={() => del.mutate()}>
            Delete track
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
