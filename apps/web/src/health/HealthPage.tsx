// What health data Outside holds about you, by where it came from (docs/adr/0022-fixes-readings-and-health.md).
// It belongs to you, not to a track, and is never shared.
import { Alert, Anchor, Button, Loader, Paper, Stack, Table, Text, Title } from "@mantine/core";
import { type HealthSource, type HealthSummaryRow, isPhoneOrigin, metricLabel } from "@outside/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, errorMessage, notifyError, qk } from "../api";
import { useUser } from "../auth/session";
import { formatCount, formatDate } from "../lib/format";

const SOURCE_LABEL: Record<HealthSource, string> = { "health-connect": "Health Connect", import: "Imported workouts" };
const originLabel = (origin: string) => (isPhoneOrigin(origin) ? "the phone itself" : origin);

export function HealthPage() {
  const tz = useUser().timezone;
  const queryClient = useQueryClient();
  const summary = useQuery({ queryKey: qk.healthSummary, queryFn: () => api.health.summary() });
  const remove = useMutation({
    mutationFn: (r: HealthSummaryRow) => api.health.remove({ metric: r.metric, source: r.source, origin: r.origin }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: qk.healthSummary }),
        queryClient.invalidateQueries({ queryKey: qk.pointDetails }),
      ]),
    onError: (e) => notifyError(e, "Couldn't delete health data"),
  });
  const rows = summary.data?.items ?? [];

  function confirmRemove(r: HealthSummaryRow) {
    const from = `${SOURCE_LABEL[r.source]}${r.origin ? ` (${originLabel(r.origin)})` : ""}`;
    if (window.confirm(`Delete all ${metricLabel(r.metric).toLowerCase()} from ${from}? This can't be undone.`))
      remove.mutate(r);
  }

  return (
    <Stack maw={1100}>
      <Title order={2}>Health data</Title>
      <Text c="dimmed" size="sm">
        Steps and heart rate from Health Connect on your phone (choose them in the app under Settings → What this phone
        sends), and heart rate, cadence and power from workouts you{" "}
        <Anchor component={Link} to="/imports" size="sm">
          import
        </Anchor>
        . It belongs to you, not to a track: nobody you share a track with sees it. Deleting it here leaves tracks and
        workouts as they are.
      </Text>

      {summary.error && <Alert color="red">{errorMessage(summary.error)}</Alert>}
      {summary.isLoading && <Loader size="sm" />}
      {summary.data && (
        <Paper withBorder>
          {rows.length > 0 ? (
            <Table verticalSpacing="sm">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Data</Table.Th>
                  <Table.Th>From</Table.Th>
                  <Table.Th ta="right">Values</Table.Th>
                  <Table.Th>Dates</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((r) => (
                  <Table.Tr key={`${r.metric}|${r.source}|${r.origin ?? ""}`}>
                    <Table.Td>
                      <Text fw={600}>{metricLabel(r.metric)}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{SOURCE_LABEL[r.source]}</Text>
                      {r.origin && (
                        <Text size="xs" c="dimmed">
                          {originLabel(r.origin)}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td ta="right">
                      <Text size="sm">{formatCount(r.values)}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">
                        {formatDate(r.firstTs, tz)} – {formatDate(r.lastTs, tz)}
                      </Text>
                    </Table.Td>
                    <Table.Td ta="right">
                      <Button
                        size="xs"
                        variant="subtle"
                        color="red"
                        loading={remove.isPending && remove.variables === r}
                        onClick={() => confirmRemove(r)}>
                        Delete
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : (
            <Text p="md" c="dimmed">
              No health data yet.
            </Text>
          )}
        </Paper>
      )}
    </Stack>
  );
}
