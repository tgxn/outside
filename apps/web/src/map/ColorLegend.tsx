// What a track colouring (speed, elevation, activity) means.
import { Box, Group, Stack, Text, Tooltip } from "@mantine/core";
import { MODES } from "./activity";
import { type ColorBy, ELEVATION_COLORS, SPEED_BANDS, SPEED_CAP_KMH, speedBandLabel } from "./trackColor";

/** What the speed or elevation colours mean. */
export function ColorLegend({
  by,
  elevation,
  activityAvailable,
}: {
  by: ColorBy;
  elevation: [number, number] | null;
  activityAvailable: boolean;
}) {
  if (by === "track") return null;
  if (by === "activity")
    return activityAvailable ? (
      <Stack gap={2}>
        <Group gap={8} style={{ rowGap: 2 }}>
          {MODES.map((m) => (
            <Group key={m.key} gap={4} wrap="nowrap">
              <Box w={14} h={4} style={{ borderRadius: 2, background: m.color }} />
              <Text size="xs">{m.label}</Text>
            </Group>
          ))}
        </Group>
        <Text size="xs" c="dimmed">
          Google Timeline's mode where there is one, otherwise what processing found from speed.
        </Text>
      </Stack>
    ) : (
      <Text size="xs" c="dimmed">
        Activity needs a month or less; longer ranges use the track colour.
      </Text>
    );
  if (by === "elevation" && !elevation)
    return (
      <Text size="xs" c="dimmed">
        No altitude recorded on the shown tracks.
      </Text>
    );
  if (by === "speed")
    return (
      <Stack gap={2}>
        {/* One block per band, equal widths; hover a block for its range. */}
        <Group gap={0} wrap="nowrap" h={10}>
          {SPEED_BANDS.map(([, c], i) => (
            <Tooltip key={i} label={speedBandLabel(i)} withinPortal>
              <Box h={10} style={{ flex: 1, background: c }} />
            </Tooltip>
          ))}
        </Group>
        <Box pos="relative" h={16}>
          {[0, 20, 50, 80, 120, 200].map((v) => {
            const i = SPEED_BANDS.findIndex(([from]) => from === v);
            const f = i / SPEED_BANDS.length;
            return (
              <Text
                key={v}
                size="xs"
                c="dimmed"
                pos="absolute"
                left={`${f * 100}%`}
                style={{ transform: v === 200 ? "translateX(-40%)" : undefined }}>
                {v === SPEED_CAP_KMH ? `${v}+` : v}
              </Text>
            );
          })}
        </Box>
        <Text size="xs" c="dimmed" ta="center">
          km/h in 10 km/h steps; magenta and purple are over 120 (reported, or implied between fixes). Grey: no speed.
        </Text>
      </Stack>
    );
  // Elevation: a smooth ramp over the view's range.
  const ticks: [number, string][] = [0, 0.5, 1].map((f) => [
    f,
    `${Math.round(elevation![0] + f * (elevation![1] - elevation![0]))}`,
  ]);
  return (
    <Stack gap={2}>
      <Box h={8} style={{ borderRadius: 4, background: `linear-gradient(to right, ${ELEVATION_COLORS.join(", ")})` }} />
      <Box pos="relative" h={16}>
        {ticks.map(([f, l]) => (
          <Text
            key={l}
            size="xs"
            c="dimmed"
            pos="absolute"
            left={`${f * 100}%`}
            style={{ transform: `translateX(${f === 0 ? "0" : f === 1 ? "-100%" : "-50%"})` }}>
            {l}
          </Text>
        ))}
      </Box>
      <Text size="xs" c="dimmed" ta="center">
        metres (GPS altitude, middle 90% of the view). Grey: no altitude recorded.
      </Text>
    </Stack>
  );
}
