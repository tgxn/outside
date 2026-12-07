// Google Timeline visits & trips for the selected range, in time order (the personal map's timelines).
// Click one to fly the map to it.
import { Box, Group, Stack, Text, UnstyledButton } from "@mantine/core";
import type { SegmentOut, Track } from "@outside/shared";
import type { FeatureCollection } from "geojson";
import { formatDistance } from "../format";
import { featureBounds } from "./overlays";

const MAX_ROWS = 300;
const MIN_SPAN_DEG = 0.003; // a stay is one point: show ~300 m around it

const hm = (ms: number, tz: string) =>
  new Date(ms).toLocaleTimeString(undefined, { timeZone: tz, hour: "2-digit", minute: "2-digit" });
const dayLabel = (ms: number, tz: string) =>
  new Date(ms).toLocaleDateString(undefined, { timeZone: tz, weekday: "short", day: "numeric", month: "short" });

function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export function segmentBounds(s: SegmentOut): [number, number, number, number] | null {
  if (!s.geom) return null;
  const fc = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: s.geom }] };
  const b = featureBounds([fc as unknown as FeatureCollection]);
  if (!b) return null;
  const [w, so, e, n] = b;
  const cx = (w + e) / 2;
  const cy = (so + n) / 2;
  const hx = Math.max(e - w, MIN_SPAN_DEG) / 2;
  const hy = Math.max(n - so, MIN_SPAN_DEG) / 2;
  return [cx - hx, cy - hy, cx + hx, cy + hy];
}

export function VisitList({
  visits,
  tz,
  multiDay,
  onPick,
}: {
  visits: { track: Track; segment: SegmentOut }[];
  tz: string;
  /** Show the date on each row (ranges longer than a day). */
  multiDay: boolean;
  onPick: (bounds: [number, number, number, number]) => void;
}) {
  if (visits.length === 0)
    return (
      <Text size="xs" c="dimmed">
        No Google Timeline visits or trips in this range.
      </Text>
    );
  let lastDay = "";
  return (
    <Stack gap={2}>
      {visits.slice(0, MAX_ROWS).map(({ track, segment: s }) => {
        const bounds = segmentBounds(s);
        const day = dayLabel(s.startTs, tz);
        const header = multiDay && day !== lastDay ? day : null;
        lastDay = day;
        const title =
          s.kind === "stay" ? (s.placeName ?? "Visit") : (s.mode ?? "Trip").replace(/_/g, " ").toLowerCase();
        const detail = [
          `${hm(s.startTs, tz)}–${hm(s.endTs, tz)}`,
          duration(s.endTs - s.startTs),
          s.kind === "move" && s.distanceM ? formatDistance(s.distanceM) : null,
          bounds ? null : "no location",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <Box key={s.id}>
            {header && (
              <Text size="xs" fw={700} c="dimmed" mt={6}>
                {header}
              </Text>
            )}
            <UnstyledButton
              className="map-picker-row"
              w="100%"
              px={4}
              py={3}
              disabled={!bounds}
              onClick={() => bounds && onPick(bounds)}
              title={track.name}>
              <Group gap={8} wrap="nowrap" align="flex-start">
                {s.kind === "stay" ? (
                  <Box
                    w={12}
                    h={12}
                    mt={4}
                    style={{
                      borderRadius: "50%",
                      border: `2.5px solid ${track.color}`,
                      background: "#fff",
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <Text c={track.color} fz={14} lh="18px" w={12} ta="center" fw={900}>
                    ⋯
                  </Text>
                )}
                <Box style={{ flex: 1, minWidth: 0 }}>
                  <Text
                    size="sm"
                    truncate
                    fw={s.kind === "stay" ? 600 : 400}
                    tt={s.kind === "move" ? "capitalize" : undefined}>
                    {title}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {detail}
                  </Text>
                </Box>
              </Group>
            </UnstyledButton>
          </Box>
        );
      })}
      {visits.length > MAX_ROWS && (
        <Text size="xs" c="dimmed">
          …and {visits.length - MAX_ROWS} more. Pick a shorter range to see them.
        </Text>
      )}
    </Stack>
  );
}
