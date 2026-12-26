// Who a track is shared with, and what each share shows (docs/adr/0023-read-only-shares.md).
import { ActionIcon, Anchor, Button, Checkbox, Group, Paper, Select, SimpleGrid, Stack, Text } from "@mantine/core";
import { type ListResponse, SHARE_OPTIONS, type ShareTrackRequest, type TrackAccessEntry } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, notifyError, qk } from "../api";
import { useShareDefaults } from "../auth/session";

const labels = (fields: string[]) =>
  SHARE_OPTIONS.filter((o) => fields.includes(o.key))
    .map((o) => o.label)
    .join(", ") || "nothing more";

function FieldChoices({ value, onChange }: { value: string[]; onChange: (fields: string[]) => void }) {
  return (
    <Checkbox.Group value={value} onChange={onChange}>
      <SimpleGrid cols={2} spacing="md" verticalSpacing={8}>
        {SHARE_OPTIONS.map((o) => (
          <Checkbox key={o.key} size="xs" value={o.key} label={o.label} />
        ))}
      </SimpleGrid>
    </Checkbox.Group>
  );
}

/** What every share that has no choice of its own shows. One setting for all your tracks. */
function DefaultFields() {
  const queryClient = useQueryClient();
  const fields = useShareDefaults();
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    // One at a time and in order, so ticking two boxes quickly keeps both.
    scope: { id: "share-defaults" },
    mutationFn: (shareFields: string[]) => api.auth.updateMe({ shareFields }),
    onMutate: (shareFields) => {
      queryClient.setQueryData(qk.me, (me: object | undefined) => me && { ...me, shareFields });
    },
    onError: (e) => {
      notifyError(e, "Couldn't change the default");
      void queryClient.invalidateQueries({ queryKey: qk.me });
    },
  });
  return (
    <Stack gap={6}>
      <Text size="sm">
        Your default also shows: <b>{labels(fields)}</b>.{" "}
        <Anchor component="button" size="sm" onClick={() => setEditing(!editing)}>
          {editing ? "Done" : "Change the default"}
        </Anchor>
      </Text>
      {editing && (
        <Paper withBorder p="sm">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">
              For all your tracks: every share that follows the default changes with it.
            </Text>
            <FieldChoices value={fields} onChange={(f) => save.mutate(f)} />
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}

export function Sharing({ trackId }: { trackId: string }) {
  const queryClient = useQueryClient();
  const accessKey = qk.trackAccess(trackId);
  const access = useQuery({ queryKey: accessKey, queryFn: () => api.tracks.access(trackId) });
  const directory = useQuery({ queryKey: qk.userDirectory, queryFn: () => api.users.directory() });
  const defaults = useShareDefaults();
  const [userId, setUserId] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: accessKey });

  const share = useMutation({
    scope: { id: `share-${trackId}` },
    mutationFn: (b: ShareTrackRequest) => api.tracks.share(trackId, b),
    onMutate: (b) => {
      queryClient.setQueryData<ListResponse<TrackAccessEntry>>(
        accessKey,
        (prev) => prev && { items: prev.items.map((a) => (a.userId === b.userId ? { ...a, fields: b.fields } : a)) },
      );
    },
    onError: (e) => {
      notifyError(e, "Couldn't update sharing");
      void refresh();
    },
  });
  const unshare = useMutation({
    scope: { id: `share-${trackId}` },
    mutationFn: (id: string) => api.tracks.unshare(trackId, id),
    onSuccess: refresh,
    onError: (e) => notifyError(e, "Couldn't stop sharing"),
  });

  const items = access.data?.items ?? [];
  const sharedIds = new Set(items.map((a) => a.userId));
  const candidates = (directory.data?.items ?? []).filter((u) => !sharedIds.has(u.id));

  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        People you share with see the track's position, time, speed, altitude and heading, and its visits and trips.
        They can't change anything, and never see your health data.
      </Text>
      <DefaultFields />
      {access.data && items.length === 0 && (
        <Text size="sm" c="dimmed">
          Not shared with anyone.
        </Text>
      )}
      {items.map((a) => (
        <Paper key={a.userId} withBorder p="sm">
          <Stack gap="xs">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm" fw={600} truncate>
                {a.username}
              </Text>
              <Group gap="xs" wrap="nowrap">
                <Select
                  size="xs"
                  w={170}
                  aria-label={`What ${a.username} sees`}
                  data={[
                    { value: "default", label: "Follows your default" },
                    { value: "own", label: "Own choice" },
                  ]}
                  value={a.fields === null ? "default" : "own"}
                  allowDeselect={false}
                  // An own choice starts from what the share shows now.
                  onChange={(v) => share.mutate({ userId: a.userId, fields: v === "own" ? defaults : null })}
                />
                <ActionIcon
                  variant="subtle"
                  color="red"
                  aria-label={`Stop sharing with ${a.username}`}
                  onClick={() => unshare.mutate(a.userId)}>
                  ✕
                </ActionIcon>
              </Group>
            </Group>
            {a.fields !== null && (
              <FieldChoices value={a.fields} onChange={(fields) => share.mutate({ userId: a.userId, fields })} />
            )}
          </Stack>
        </Paper>
      ))}
      <Group align="flex-end" gap="xs">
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
        <Button
          size="xs"
          disabled={!userId}
          loading={share.isPending && share.variables.userId === userId}
          onClick={() =>
            userId &&
            share.mutate(
              { userId, fields: null },
              {
                onSuccess: () => {
                  setUserId(null);
                  void refresh();
                },
              },
            )
          }>
          Share
        </Button>
      </Group>
    </Stack>
  );
}
