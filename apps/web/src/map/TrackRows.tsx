// The map's Tracks section: every track you can read, yours first (on unless you turn them off), then
// tracks shared with you (off unless you turn them on). docs/adr/0018-tracks-and-collections.md
import { ActionIcon, ColorSwatch, Menu, Stack, Text } from "@mantine/core";
import type { Track } from "@outside/shared";
import { Link } from "react-router";
import { formatCount } from "../format";
import { PanelRow } from "../layout/SidePanel";

export function monthYear(ms: number, tz: string): string {
  return new Date(ms).toLocaleDateString(undefined, { timeZone: tz, year: "numeric", month: "short" });
}

/** Every track you can read, yours first, each with a toggle. */
export function TrackRows(props: {
  tracks: Track[];
  isOn: (t: Track) => boolean;
  userId: string;
  counts: Map<string, number>;
  unit: string;
  tz: string;
  onToggle: (t: Track) => void;
  onOnly: (t: Track) => void;
  onGo: (ms: number) => void;
}) {
  const { tracks, isOn, userId, counts, unit, tz, onToggle, onOnly, onGo } = props;
  const own = tracks.filter((t) => t.ownerId === userId);
  const shared = tracks.filter((t) => t.ownerId !== userId);
  const row = (t: Track) => {
    const n = counts.get(t.id);
    const span = t.firstTs && t.lastTs ? `${monthYear(t.firstTs, tz)}–${monthYear(t.lastTs, tz)}` : "no points yet";
    return (
      <PanelRow
        key={t.id}
        checked={isOn(t)}
        onToggle={() => onToggle(t)}
        label={`Show ${t.name}`}
        mark={<ColorSwatch color={t.color} size={14} />}
        title={
          <Text size="sm" fw={600} truncate>
            {t.name}
          </Text>
        }
        detail={
          <Text size="xs" c="dimmed" truncate>
            {isOn(t) && n !== undefined ? `${formatCount(n)} ${unit} shown · ${span}` : span}
          </Text>
        }
        menu={
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`${t.name} options`}>
                ⋯
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => onOnly(t)}>Show only this</Menu.Item>
              {t.firstTs && <Menu.Item onClick={() => onGo(t.firstTs!)}>Go to first day</Menu.Item>}
              {t.lastTs && <Menu.Item onClick={() => onGo(t.lastTs!)}>Go to last day</Menu.Item>}
              <Menu.Item component={Link} to="/tracks">
                Colour, name & sharing…
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        }
      />
    );
  };
  return (
    <Stack gap={8}>
      {tracks.length === 0 && (
        <Text size="xs" c="dimmed">
          No tracks yet. Add a device or import your history.
        </Text>
      )}
      {own.map(row)}
      {shared.length > 0 && (
        <Text size="xs" fw={600} c="dimmed" mt={4} pl={30}>
          Shared with you
        </Text>
      )}
      {shared.map(row)}
    </Stack>
  );
}
