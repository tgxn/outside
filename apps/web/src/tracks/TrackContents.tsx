// What's in a track (GET /tracks/:id/contents): points, visits and trips, days per year and the
// imports that wrote to it, so you can tell what a track is for before keeping or deleting it.
import {
  Alert,
  Badge,
  Button,
  ColorSwatch,
  Drawer,
  Group,
  Loader,
  Progress,
  SimpleGrid,
  Stack,
  Table,
  Text,
} from "@mantine/core";
import { dayKey, type Track, type TrackContents as Contents } from "@outside/shared";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { api, errorMessage, qk } from "../api";
import { useUser } from "../auth/session";
import { formatCount, formatDate, formatDistance } from "../lib/format";

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <Stack gap={0}>
      <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
        {label}
      </Text>
      <Text fw={600}>{value}</Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </Stack>
  );
}

const segCount = (c: Contents, kind: "stay" | "move", source?: "pipeline") =>
  c.segments
    .filter((s) => s.kind === kind && (source ? s.source === source : s.source !== "pipeline"))
    .reduce((n, s) => n + s.count, 0);

export function TrackContentsDrawer({ track, onClose }: { track: Track; onClose: () => void }) {
  const user = useUser();
  const tz = user.timezone;
  const contents = useQuery({ queryKey: qk.trackContents(track.id), queryFn: () => api.tracks.contents(track.id) });
  const c = contents.data;
  const maxDays = Math.max(1, ...(c?.years.map((y) => y.days) ?? []));

  return (
    <Drawer
      opened
      onClose={onClose}
      position="right"
      size="lg"
      title={
        <Group gap="xs">
          <ColorSwatch color={track.color} size={14} />
          <Text fw={700}>{track.name}</Text>
        </Group>
      }>
      {contents.isLoading && <Loader size="sm" />}
      {contents.error && <Alert color="red">{errorMessage(contents.error)}</Alert>}
      {c && (
        <Stack gap="lg">
          {c.points.raw === 0 && (
            <Alert color="yellow" title="No location points">
              This track has nothing to draw as a line or to process
              {c.segments.length > 0 ? ": only visits and trips, which can't be shown without points" : ""}. You can
              delete it.
            </Alert>
          )}

          <SimpleGrid cols={3} spacing="md">
            <Stat
              label="Points"
              value={formatCount(c.points.raw)}
              hint={
                c.points.processed !== null ? `${formatCount(c.points.processed)} after cleaning` : "not processed yet"
              }
            />
            <Stat
              label="Visits"
              value={formatCount(segCount(c, "stay") + segCount(c, "stay", "pipeline"))}
              hint={`${formatCount(segCount(c, "stay"))} imported · ${formatCount(segCount(c, "stay", "pipeline"))} found`}
            />
            <Stat
              label="Trips"
              value={formatCount(segCount(c, "move") + segCount(c, "move", "pipeline"))}
              hint={`${formatCount(segCount(c, "move"))} imported · ${formatCount(segCount(c, "move", "pipeline"))} found`}
            />
            <Stat label="Places visited" value={formatCount(c.placesVisited)} />
            <Stat label="Workouts" value={formatCount(c.activities)} />
            {c.readings !== null && (
              <Stat label="Phone readings" value={formatCount(c.readings)} hint="battery, network, sensors" />
            )}
            <Stat
              label="Days with data"
              value={formatCount(c.years.reduce((n, y) => n + y.days, 0))}
              hint={c.years.length ? `${c.years[0]!.year}–${c.years[c.years.length - 1]!.year}` : undefined}
            />
          </SimpleGrid>

          {(c.points.firstTs !== null || c.points.lastTs !== null) && (
            <Group gap="xs">
              {c.points.firstTs !== null && (
                <Button size="xs" variant="default" component={Link} to={`/map?day=${dayKey(c.points.firstTs, tz)}`}>
                  First day: {formatDate(c.points.firstTs, tz)}
                </Button>
              )}
              {c.points.lastTs !== null && (
                <Button size="xs" variant="default" component={Link} to={`/map?day=${dayKey(c.points.lastTs, tz)}`}>
                  Last day: {formatDate(c.points.lastTs, tz)}
                </Button>
              )}
            </Group>
          )}

          {c.years.length > 0 && (
            <Stack gap={6}>
              <Text size="sm" fw={700}>
                By year
              </Text>
              {c.years.map((y) => (
                <Group key={y.year} gap="sm" wrap="nowrap">
                  <Text size="sm" w={40}>
                    {y.year}
                  </Text>
                  <Progress value={(y.days / maxDays) * 100} color={track.color} flex={1} size="lg" />
                  <Text size="xs" c="dimmed" w={190} ta="right">
                    {y.days} days · {formatCount(y.points)} pts
                    {y.distanceM !== null ? ` · ${formatDistance(y.distanceM)}` : ""}
                  </Text>
                </Group>
              ))}
            </Stack>
          )}

          <Stack gap={6}>
            <Text size="sm" fw={700}>
              Where it came from
            </Text>
            {c.livePoints > 0 && (
              <Text size="sm">
                <Badge variant="light" color="green" mr="xs">
                  live
                </Badge>
                {formatCount(c.livePoints)} points uploaded by a device
              </Text>
            )}
            {c.imports && c.imports.length > 0 ? (
              <Table verticalSpacing={4}>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Import</Table.Th>
                    <Table.Th>Date</Table.Th>
                    <Table.Th ta="right">Points</Table.Th>
                    <Table.Th ta="right">Visits & trips</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {c.imports.map((i) => (
                    <Table.Tr key={i.id}>
                      <Table.Td>
                        <Text size="sm" component={Link} to="/imports" td="underline">
                          {i.label}
                        </Text>
                      </Table.Td>
                      <Table.Td>{formatDate(i.createdAt, tz)}</Table.Td>
                      <Table.Td ta="right">{formatCount(i.points)}</Table.Td>
                      <Table.Td ta="right">{formatCount(i.segments)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            ) : (
              c.imports &&
              c.livePoints === 0 && (
                <Text size="sm" c="dimmed">
                  Nothing yet.
                </Text>
              )
            )}
          </Stack>

          {c.version && (
            <Text size="xs" c="dimmed">
              Processed version from {formatDate(c.version.createdAt, tz)} (pipeline {c.version.pipelineVersion},{" "}
              {c.version.status}).{track.access === "owner" && " Tune it under Processing."}
            </Text>
          )}
        </Stack>
      )}
    </Drawer>
  );
}
