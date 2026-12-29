// Which collections are on the map: a searchable dropdown grouped by folder. Tick a collection (or a
// whole folder) to add it to what's shown, click a name to show only that one.
import {
  Anchor,
  Button,
  Checkbox,
  Group,
  Popover,
  ScrollArea,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import type { Collection } from "@outside/shared";
import { useMemo, useState } from "react";
import { formatCount } from "../lib/format";

/** Everything in a collection: places, notes, lines and areas. */
export const itemCount = (t: Collection) => t.placeCount + t.noteCount + t.lineCount + t.areaCount;

export function CollectionPicker({
  collections,
  value,
  onChange,
}: {
  collections: Collection[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = collections.filter(
      (t) => !q || t.name.toLowerCase().includes(q) || t.folderName?.toLowerCase().includes(q),
    );
    const by = new Map<string, Collection[]>();
    for (const t of hit)
      (by.get(t.folderName ?? "") ?? by.set(t.folderName ?? "", []).get(t.folderName ?? "")!).push(t);
    return [...by.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
  }, [collections, query]);

  const on = collections.filter((t) => value.includes(t.id));
  const summary =
    on.length === 0 ? "Add collections" : on.length === 1 ? on[0]!.name : `${on[0]!.name} + ${on.length - 1} more`;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const toggleAll = (items: Collection[]) => {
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
            placeholder={`Search ${collections.length} collections`}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            data-autofocus
          />
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              Tick to add. Click a name to show only that one.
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
                  No collections match.
                </Text>
              )}
              {groups.map(([group, items]) => (
                <Stack key={group} gap={2}>
                  {group && (
                    // A folder is a heading with "add all", so it doesn't read as another tickbox.
                    <Group gap="sm" wrap="nowrap" justify="space-between" px={4} mt={4}>
                      <Text size="xs" fw={700} c="dimmed" tt="uppercase" truncate>
                        {group}
                      </Text>
                      <Anchor size="xs" component="button" onClick={() => toggleAll(items)}>
                        {items.every((t) => value.includes(t.id)) ? "Remove all" : "Add all"}
                      </Anchor>
                    </Group>
                  )}
                  {items.map((t) => (
                    <Group key={t.id} gap="sm" wrap="nowrap" className="hover-row" px={4} py={4}>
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
