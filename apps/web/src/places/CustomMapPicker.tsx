// Which custom maps are on the map: a searchable dropdown grouped by folder. Tick a custom map (or a
// whole folder) to add it to what's shown, click a name to show only that one.
import { Button, Checkbox, Group, Popover, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import type { CustomMap } from "@outside/shared";
import { useMemo, useState } from "react";
import { formatCount } from "../format";

/** Everything in a custom map: places, notes, lines and areas. */
export const itemCount = (t: CustomMap) => t.placeCount + t.noteCount + t.lineCount + t.areaCount;

export function CustomMapPicker({
  tags,
  value,
  onChange,
}: {
  tags: CustomMap[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = tags.filter((t) => !q || t.name.toLowerCase().includes(q) || t.groupName?.toLowerCase().includes(q));
    const by = new Map<string, CustomMap[]>();
    for (const t of hit) (by.get(t.groupName ?? "") ?? by.set(t.groupName ?? "", []).get(t.groupName ?? "")!).push(t);
    return [...by.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
  }, [tags, query]);

  const on = tags.filter((t) => value.includes(t.id));
  const summary =
    on.length === 0 ? "Add custom maps" : on.length === 1 ? on[0]!.name : `${on[0]!.name} + ${on.length - 1} more`;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const toggleAll = (items: CustomMap[]) => {
    const ids = items.map((t) => t.id);
    const allOn = ids.every((id) => value.includes(id));
    onChange(allOn ? value.filter((id) => !ids.includes(id)) : [...new Set([...value, ...ids])]);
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
            placeholder={`Search ${tags.length} custom maps`}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            data-autofocus
          />
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              Tick to add (a folder: all of it). Click a name to show only that one.
            </Text>
            {value.length > 0 && (
              <Button size="compact-xs" variant="subtle" onClick={() => onChange([])}>
                Clear
              </Button>
            )}
          </Group>
          <ScrollArea.Autosize mah={380}>
            <Stack gap={8}>
              {groups.length === 0 && (
                <Text size="sm" c="dimmed">
                  No custom maps match.
                </Text>
              )}
              {groups.map(([group, items]) => (
                <Stack key={group} gap={2}>
                  {group && (
                    <Group gap="sm" wrap="nowrap" px={4}>
                      <Checkbox
                        size="xs"
                        checked={items.every((t) => value.includes(t.id))}
                        indeterminate={
                          !items.every((t) => value.includes(t.id)) && items.some((t) => value.includes(t.id))
                        }
                        onChange={() => toggleAll(items)}
                        aria-label={`Show all of ${group}`}
                      />
                      <Text size="xs" fw={700} c="dimmed" tt="uppercase">
                        {group}
                      </Text>
                    </Group>
                  )}
                  {items.map((t) => (
                    <Group key={t.id} gap="sm" wrap="nowrap" className="map-picker-row" px={4} py={4}>
                      <Checkbox
                        size="sm"
                        color={t.color ?? undefined}
                        checked={value.includes(t.id)}
                        onChange={() => toggle(t.id)}
                        aria-label={`Show ${t.name}`}
                      />
                      <UnstyledButton
                        onClick={() => {
                          onChange([t.id]);
                          setOpened(false);
                        }}
                        style={{ flex: 1, minWidth: 0 }}>
                        <Group gap="xs" wrap="nowrap" justify="space-between">
                          <Text size="sm" truncate fw={value.includes(t.id) ? 600 : 400}>
                            {t.name}
                          </Text>
                          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                            {formatCount(itemCount(t))}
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
