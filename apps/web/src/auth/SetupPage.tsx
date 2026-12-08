import { Alert, Button, Center, Paper, PasswordInput, Select, Stack, Text, TextInput, Title } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { api, errorMessage, qk } from "../api";
import logo from "../assets/logo-256.png";
import { useSetupStatus } from "./session";

const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function SetupPage() {
  const status = useSetupStatus();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [timezone, setTimezone] = useState<string | null>(browserTz);
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);

  const setup = useMutation({
    mutationFn: () =>
      api.auth.setup({ username, password, displayName: displayName || undefined, timezone: timezone ?? "UTC" }),
    onSuccess: (me) => {
      queryClient.setQueryData(qk.setup, { needed: false });
      queryClient.setQueryData(qk.me, me);
      navigate("/map", { replace: true });
    },
  });

  if (status.data && !status.data.needed) return <Navigate to="/login" replace />;

  const mismatch = confirm.length > 0 && confirm !== password;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!mismatch) setup.mutate();
  };

  return (
    <Center h="100%" p="md">
      <Paper withBorder shadow="sm" p="xl" w={420}>
        <form onSubmit={submit}>
          <Stack>
            <Stack gap={4} align="center">
              <img src={logo} alt="" height={96} />
              <Title order={2}>Welcome to Outside</Title>
            </Stack>
            <Text c="dimmed" size="sm">
              Create the first admin account. Setup is only available while no users exist.
            </Text>
            {setup.error && <Alert color="red">{errorMessage(setup.error)}</Alert>}
            <TextInput
              label="Username"
              required
              value={username}
              onChange={(e) => setUsername(e.currentTarget.value)}
            />
            <TextInput
              label="Display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.currentTarget.value)}
            />
            <PasswordInput
              label="Password"
              description="At least 8 characters"
              required
              value={password}
              onChange={(e) => setPassword(e.currentTarget.value)}
            />
            <PasswordInput
              label="Confirm password"
              required
              value={confirm}
              error={mismatch ? "Passwords don't match" : undefined}
              onChange={(e) => setConfirm(e.currentTarget.value)}
            />
            <Select
              label="Timezone"
              description="Used for day boundaries"
              searchable
              data={zones}
              value={timezone}
              onChange={setTimezone}
            />
            <Button type="submit" loading={setup.isPending} disabled={mismatch}>
              Create admin
            </Button>
          </Stack>
        </form>
      </Paper>
    </Center>
  );
}
