// Which place lists are on the map (like the maps picker): a searchable dropdown grouped by list
// group. Tick a list to add it to what's shown, click its name to show only that list.
import { Button, Checkbox, Group, Popover, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import type { LibraryTag } from "@outside/shared";
import { useMemo, useState } from "react";
import { formatCount } from "../format";

export function ListPicker({
  tags,
  value,
  onChange,
}: {
  tags: LibraryTag[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = tags.filter((t) => !q || t.name.toLowerCase().includes(q) || t.groupName?.toLowerCase().includes(q));
    const by = new Map<string, LibraryTag[]>();
    for (const t of hit) (by.get(t.groupName ?? "") ?? by.set(t.groupName ?? "", []).get(t.groupName ?? "")!).push(t);
    return [...by.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
  }, [tags, query]);

  const on = tags.filter((t) => value.includes(t.id));
  const summary =
    on.length === 0 ? "No lists on" : on.length === 1 ? on[0]!.name : `${on[0]!.name} + ${on.length - 1} more`;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);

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
            placeholder={`Search ${tags.length} lists`}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            data-autofocus
          />
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              Tick to add a list. Click a name to show only that list.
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
                  No lists match.
                </Text>
              )}
              {groups.map(([group, items]) => (
                <Stack key={group} gap={2}>
                  {group && (
                    <Text size="xs" fw={700} c="dimmed" tt="uppercase">
                      {group}
                    </Text>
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
                            {formatCount(t.placeCount)}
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
