import {
  Alert,
  Badge,
  Button,
  Code,
  ColorSwatch,
  CopyButton,
  Group,
  Image,
  Menu,
  Modal,
  Paper,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import type { Device, DeviceState, PairingCode, Track } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { type FormEvent, useEffect, useState } from "react";
import { api, errorMessage, notifyError, qk } from "../api";
import { useUser } from "../auth";
import { formatAgo, formatCount } from "../format";

const STATE_BADGE: Record<DeviceState, { color: string; label: string }> = {
  pending: { color: "yellow", label: "waiting for phone" },
  active: { color: "green", label: "active" },
  revoked: { color: "gray", label: "revoked" },
};

export function DevicesPage() {
  const user = useUser();
  const queryClient = useQueryClient();
  const devices = useQuery({ queryKey: qk.devices, queryFn: () => api.devices.list() });
  const tracks = useQuery({ queryKey: qk.tracks, queryFn: () => api.tracks.list() });
  const [adding, setAdding] = useState(false);
  const [pairing, setPairing] = useState<Device | null>(null);
  const [renaming, setRenaming] = useState<Device | null>(null);
  const canUpload = user.role === "admin" || user.canUpload;
  const trackOf = (id: string) => tracks.data?.items.find((t) => t.id === id);
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.devices });
    void queryClient.invalidateQueries({ queryKey: qk.tracks });
  };

  const revoke = useMutation({
    mutationFn: (id: string) => api.devices.revoke(id),
    onSuccess: invalidate,
    onError: (e) => notifyError(e, "Couldn't revoke device"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.devices.remove(id),
    onSuccess: invalidate,
    onError: (e) => notifyError(e, "Couldn't delete device"),
  });

  return (
    <Stack maw={1100}>
      <Group justify="space-between">
        <Title order={2}>Devices</Title>
        {canUpload && <Button onClick={() => setAdding(true)}>Add device</Button>}
      </Group>
      <Text c="dimmed" size="sm">
        Each device records into its own track, named after the device. To move a device to a new phone without
        splitting its history, re-pair it.
      </Text>

      <Paper withBorder>
        <Table verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Device</Table.Th>
              <Table.Th>Track</Table.Th>
              <Table.Th>State</Table.Th>
              <Table.Th>Last seen</Table.Th>
              <Table.Th>Battery</Table.Th>
              <Table.Th>Queue</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {devices.data?.items.map((d) => (
              <DeviceRow
                key={d.id}
                device={d}
                track={trackOf(d.trackId)}
                onPair={() => setPairing(d)}
                onRename={() => setRenaming(d)}
                onRevoke={() => {
                  if (window.confirm(`Revoke "${d.name}"? The phone's token stops working; re-pair to use it again.`))
                    revoke.mutate(d.id);
                }}
                onDelete={() => {
                  if (window.confirm(`Delete device "${d.name}"? Its track and all recorded points are kept.`))
                    remove.mutate(d.id);
                }}
              />
            ))}
          </Table.Tbody>
        </Table>
        {devices.data?.items.length === 0 && (
          <Text p="md" c="dimmed">
            No devices yet.{canUpload ? " Add one to start recording." : ""}
          </Text>
        )}
      </Paper>

      {adding && <AddDeviceModal onClose={() => setAdding(false)} onCreated={invalidate} />}
      {pairing && <PairModal device={pairing} onClose={() => setPairing(null)} />}
      {renaming && <RenameModal device={renaming} onClose={() => setRenaming(null)} onSaved={invalidate} />}
    </Stack>
  );
}

interface RowProps {
  device: Device;
  track: Track | undefined;
  onPair: () => void;
  onRename: () => void;
  onRevoke: () => void;
  onDelete: () => void;
}

function DeviceRow({ device: d, track, ...actions }: RowProps) {
  const badge = STATE_BADGE[d.state];
  return (
    <Table.Tr>
      <Table.Td>
        <Text fw={600}>{d.name}</Text>
        <Text size="xs" c="dimmed">
          {d.platform ?? "not paired yet"}
          {d.lastStatus?.appVersion ? ` · v${d.lastStatus.appVersion}` : ""}
        </Text>
      </Table.Td>
      <Table.Td>
        {track ? (
          <Group gap="xs" wrap="nowrap">
            <ColorSwatch color={track.color} size={12} />
            <Text size="sm">{formatCount(track.pointCount)} points</Text>
          </Group>
        ) : (
          "–"
        )}
      </Table.Td>
      <Table.Td>
        <Badge color={badge.color} variant="light">
          {badge.label}
        </Badge>
      </Table.Td>
      <Table.Td>{formatAgo(d.lastSeenAt)}</Table.Td>
      <Table.Td>{d.lastStatus?.battery !== undefined ? `${d.lastStatus.battery}%` : "–"}</Table.Td>
      <Table.Td>{d.lastStatus?.queue ? `${d.lastStatus.queue.unsent} unsent` : "–"}</Table.Td>
      <Table.Td>
        <Group gap="xs" justify="flex-end" wrap="nowrap">
          <Button size="xs" variant={d.state === "active" ? "default" : "filled"} onClick={actions.onPair}>
            {d.state === "active" ? "Re-pair" : "Pair phone"}
          </Button>
          <Menu position="bottom-end">
            <Menu.Target>
              <Button size="xs" variant="subtle" aria-label="More actions">
                ⋯
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={actions.onRename}>Rename</Menu.Item>
              {d.state === "active" && <Menu.Item onClick={actions.onRevoke}>Revoke token</Menu.Item>}
              <Menu.Divider />
              <Menu.Item color="red" onClick={actions.onDelete}>
                Delete device (keep track)
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}

function AddDeviceModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.devices.create({ name: name.trim() }),
    onSuccess: onCreated,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };

  return (
    <Modal opened onClose={onClose} title={create.data ? `Pair “${create.data.device.name}”` : "Add device"} size="lg">
      {create.data ? (
        <PairingPanel code={create.data.pairing} onDone={onClose} />
      ) : (
        <form onSubmit={submit}>
          <Stack>
            {create.error && <Alert color="red">{errorMessage(create.error)}</Alert>}
            <TextInput
              label="Device name"
              description="Also the name of the track it records into"
              placeholder="e.g. Pixel 8"
              autoFocus
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={create.isPending} disabled={!name.trim()}>
                Create and pair
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}

function PairModal({ device, onClose }: { device: Device; onClose: () => void }) {
  const code = useQuery({
    queryKey: ["pairing-code", device.id],
    queryFn: () => api.devices.pairingCode(device.id),
    staleTime: Infinity,
    gcTime: 0,
  });
  return (
    <Modal
      opened
      onClose={onClose}
      title={`${device.state === "active" ? "Re-pair" : "Pair"} “${device.name}”`}
      size="lg">
      {device.state === "active" && (
        <Alert color="yellow" mb="md">
          Pairing a phone with this code replaces the current one: its token stops working. Recording continues in the
          same track.
        </Alert>
      )}
      {code.error && <Alert color="red">{errorMessage(code.error)}</Alert>}
      {code.data && <PairingPanel code={code.data} onDone={onClose} />}
    </Modal>
  );
}

function PairingPanel({ code, onDone }: { code: PairingCode; onDone: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    void QRCode.toDataURL(code.qrUri, { margin: 1, width: 240 }).then(setQr);
  }, [code.qrUri]);

  const origin = window.location.origin;
  const pairCmd = `curl -s -X POST ${origin}/api/v1/devices/pair -H 'Content-Type: application/json' -d '{"code":"${code.code}","platform":"curl"}'`;
  const ingestCmd = `curl -s -X POST ${origin}/api/v1/ingest/points \\
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \\
  -d "{\\"points\\":[{\\"ts\\":$(date +%s%3N),\\"lat\\":-33.8688,\\"lon\\":151.2093,\\"acc\\":10}]}"`;

  return (
    <Stack>
      <Group align="flex-start" wrap="nowrap">
        {qr && <Image src={qr} w={200} h={200} alt="Pairing QR code" />}
        <Stack gap="xs">
          <Text size="sm">Scan with the Outside app, or enter the code:</Text>
          <Text ff="monospace" fz={28} fw={700}>
            {code.code}
          </Text>
          <Text size="xs" c="dimmed">
            Single use · expires {new Date(code.expiresAt).toLocaleTimeString()}
          </Text>
        </Stack>
      </Group>
      <Text size="sm" fw={600}>
        No app yet? Pair and send a test point with curl:
      </Text>
      <CommandBlock label="1. Pair (prints the device token once)" cmd={pairCmd} />
      <CommandBlock label="2. Ingest (set TOKEN=od_… from step 1)" cmd={ingestCmd} />
      <Group justify="flex-end">
        <Button onClick={onDone}>Done</Button>
      </Group>
    </Stack>
  );
}

function RenameModal({ device, onClose, onSaved }: { device: Device; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(device.name);
  const save = useMutation({
    mutationFn: () => api.devices.update(device.id, { name: name.trim() }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title="Rename device">
      <Stack>
        {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
        <TextInput
          label="Name"
          description="Renames its track too"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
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

function CommandBlock({ label, cmd }: { label: string; cmd: string }) {
  return (
    <Stack gap={4}>
      <Group justify="space-between">
        <Text size="xs" c="dimmed">
          {label}
        </Text>
        <CopyButton value={cmd}>
          {({ copied, copy }) => (
            <Button size="compact-xs" variant="subtle" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </Button>
          )}
        </CopyButton>
      </Group>
      <Code block style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
        {cmd}
      </Code>
    </Stack>
  );
}
