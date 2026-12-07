// Which maps are on (docs/16-maps-and-library.md#revised-2026-12-05-planned-step-3c). Dozens of maps
// are normal (one per My Maps file), so it's a searchable dropdown: tick a map to add it to what's
// shown (or untick to remove it), click its name to switch to that map alone.
import { Button, Checkbox, Group, Popover, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import type { MapSummary } from "@outside/shared";
import { useMemo, useState } from "react";
import { formatCount } from "../format";

function groupsOf(maps: MapSummary[], query: string): { label: string; maps: MapSummary[] }[] {
  const q = query.trim().toLowerCase();
  const hit = (m: MapSummary) => !q || m.name.toLowerCase().includes(q);
  const byName = (a: MapSummary, b: MapSummary) => a.name.localeCompare(b.name);
  return [
    { label: "Personal", maps: maps.filter((m) => m.kind === "personal" && hit(m)) },
    { label: "Your maps", maps: maps.filter((m) => m.kind !== "personal" && !m.importId && hit(m)).sort(byName) },
    { label: "Imported", maps: maps.filter((m) => m.kind !== "personal" && m.importId && hit(m)).sort(byName) },
  ].filter((g) => g.maps.length > 0);
}

export function MapPicker({
  maps,
  value,
  onChange,
}: {
  maps: MapSummary[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => groupsOf(maps, query), [maps, query]);

  const on = maps.filter((m) => value.includes(m.id));
  const summary =
    on.length === 0 ? "No maps on" : on.length === 1 ? on[0]!.name : `${on[0]!.name} + ${on.length - 1} more`;

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const only = (id: string) => {
    onChange([id]);
    setOpened(false);
  };

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      width={380}
      shadow="md"
      trapFocus
      onClose={() => setQuery("")}>
      <Popover.Target>
        <Button
          variant="default"
          size="sm"
          fullWidth
          justify="space-between"
          rightSection="▾"
          onClick={() => setOpened((o) => !o)}>
          <Text size="sm" truncate>
            {summary}
          </Text>
        </Button>
      </Popover.Target>
      <Popover.Dropdown p="xs">
        <Stack gap="xs">
          <TextInput
            size="sm"
            placeholder={`Search ${maps.length} maps`}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            data-autofocus
          />
          <Text size="xs" c="dimmed">
            Tick to add a map to what's shown. Click a name to show only that map.
          </Text>
          <ScrollArea.Autosize mah={380}>
            <Stack gap={8}>
              {groups.length === 0 && (
                <Text size="sm" c="dimmed">
                  No maps match.
                </Text>
              )}
              {groups.map((g) => (
                <Stack key={g.label} gap={2}>
                  <Text size="xs" fw={700} c="dimmed" tt="uppercase">
                    {g.label}
                  </Text>
                  {g.maps.map((m) => (
                    <Group key={m.id} gap="sm" wrap="nowrap" className="map-picker-row" px={4} py={4}>
                      <Checkbox
                        size="sm"
                        checked={value.includes(m.id)}
                        onChange={() => toggle(m.id)}
                        aria-label={`Add ${m.name} to what's shown`}
                      />
                      <UnstyledButton onClick={() => only(m.id)} style={{ flex: 1, minWidth: 0 }}>
                        <Group gap="xs" wrap="nowrap" justify="space-between">
                          <Text size="sm" truncate fw={value.includes(m.id) ? 600 : 400}>
                            {m.name}
                          </Text>
                          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                            {formatCount(m.itemCount)} {m.itemCount === 1 ? "item" : "items"}
                          </Text>
                        </Group>
                      </UnstyledButton>
                    </Group>
                  ))}
                </Stack>
              ))}
            </Stack>
          </ScrollArea.Autosize>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
