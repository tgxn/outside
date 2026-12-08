import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  Paper,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { Role, User } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Navigate } from "react-router";
import { api, errorMessage, notifyError, qk } from "../api";
import { useUser } from "../auth/session";
import { formatDateTime } from "../lib/format";

export function AdminPage() {
  const me = useUser();
  const queryClient = useQueryClient();
  const users = useQuery({ queryKey: qk.users, queryFn: () => api.users.list(), enabled: me.role === "admin" });
  const [resetting, setResetting] = useState<User | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.users });

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof api.users.update>[1] }) =>
      api.users.update(id, patch),
    onSuccess: invalidate,
    onError: (e) => notifyError(e, "Couldn't update user"),
  });

  if (me.role !== "admin") return <Navigate to="/map" replace />;

  return (
    <Stack maw={1100}>
      <Title order={2}>Users</Title>
      <Text c="dimmed" size="sm">
        Admins manage accounts and upload permission. Track data stays private unless its owner shares it.
      </Text>
      <CreateUser onCreated={invalidate} />
      <Paper withBorder>
        <Table verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>User</Table.Th>
              <Table.Th>Role</Table.Th>
              <Table.Th>Can upload</Table.Th>
              <Table.Th>Disabled</Table.Th>
              <Table.Th>Timezone</Table.Th>
              <Table.Th>Created</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {users.data?.items.map((u) => (
              <Table.Tr key={u.id}>
                <Table.Td>
                  <Text fw={600}>{u.username}</Text>
                  {u.displayName && (
                    <Text size="xs" c="dimmed">
                      {u.displayName}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Select
                    size="xs"
                    w={100}
                    data={["admin", "user"]}
                    value={u.role}
                    allowDeselect={false}
                    onChange={(v) => v && v !== u.role && update.mutate({ id: u.id, patch: { role: v as Role } })}
                  />
                </Table.Td>
                <Table.Td>
                  {u.role === "admin" ? (
                    <Badge variant="light">always</Badge>
                  ) : (
                    <Switch
                      checked={u.canUpload}
                      onChange={(e) => update.mutate({ id: u.id, patch: { canUpload: e.currentTarget.checked } })}
                    />
                  )}
                </Table.Td>
                <Table.Td>
                  <Switch
                    color="red"
                    checked={u.disabledAt !== null}
                    disabled={u.id === me.id}
                    onChange={(e) => update.mutate({ id: u.id, patch: { disabled: e.currentTarget.checked } })}
                  />
                </Table.Td>
                <Table.Td>{u.timezone}</Table.Td>
                <Table.Td>{formatDateTime(u.createdAt, me.timezone)}</Table.Td>
                <Table.Td>
                  <Button size="xs" variant="default" onClick={() => setResetting(u)}>
                    Reset password
                  </Button>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Paper>
      {resetting && <ResetPassword user={resetting} onClose={() => setResetting(null)} />}
    </Stack>
  );
}

function CreateUser({ onCreated }: { onCreated: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [canUpload, setCanUpload] = useState(false);
  const create = useMutation({
    mutationFn: () => api.users.create({ username, password, canUpload }),
    onSuccess: () => {
      setUsername("");
      setPassword("");
      onCreated();
    },
    onError: (e) => notifyError(e, "Couldn't create user"),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Paper withBorder p="md">
      <form onSubmit={submit}>
        <Group align="flex-end">
          <TextInput label="Username" required value={username} onChange={(e) => setUsername(e.currentTarget.value)} />
          <PasswordInput
            label="Initial password"
            required
            w={220}
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
          />
          <Switch
            label="Can upload"
            checked={canUpload}
            onChange={(e) => setCanUpload(e.currentTarget.checked)}
            mb={8}
          />
          <Button type="submit" loading={create.isPending}>
            Create user
          </Button>
        </Group>
      </form>
    </Paper>
  );
}

function ResetPassword({ user, onClose }: { user: User; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const reset = useMutation({
    mutationFn: () => api.users.resetPassword(user.id, password),
    onSuccess: () => {
      notifications.show({
        color: "green",
        message: `Password reset for ${user.username}; their sessions were ended.`,
      });
      onClose();
    },
  });
  return (
    <Modal opened onClose={onClose} title={`Reset password for ${user.username}`}>
      <Stack>
        {reset.error && <Alert color="red">{errorMessage(reset.error)}</Alert>}
        <PasswordInput label="New password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={reset.isPending} disabled={password.length < 8} onClick={() => reset.mutate()}>
            Reset
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
