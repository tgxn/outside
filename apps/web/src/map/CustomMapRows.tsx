// The map's Custom maps section (docs/adr/0018-tracks-and-custom-maps.md): the custom maps you've added,
// by folder, each (and each folder) with a show/hide tick and a menu.
import { ActionIcon, Box, Checkbox, ColorSwatch, Group, Menu, Stack, Text } from "@mantine/core";
import type { CustomMap } from "@outside/shared";
import { formatCount } from "../format";
import { ICON_GLYPH } from "./markers";

/** "12 places · 3 notes · 2 lines · 1 area". */
export function contentsOf(t: CustomMap): string {
  const parts: [number, string][] = [
    [t.placeCount, "place"],
    [t.noteCount, "note"],
    [t.lineCount, "line"],
    [t.areaCount, "area"],
  ];
  const s = parts
    .filter(([n]) => n > 0)
    .map(([n, w]) => `${formatCount(n)} ${w}${n === 1 ? "" : "s"}`)
    .join(" · ");
  return s || "empty";
}

export function CustomMapRows(props: {
  /** The custom maps added to the panel, shown or not. */
  maps: CustomMap[];
  isOn: (id: string) => boolean;
  /** The colour each is drawn in. */
  colorOf: (m: CustomMap) => string;
  onToggle: (ids: string[], on: boolean) => void;
  onOnly: (id: string) => void;
  onZoom: (m: CustomMap) => void;
  onStyle: (m: CustomMap) => void;
  onEdit: (m: CustomMap) => void;
  onRemove: (id: string) => void;
}) {
  const { maps, isOn, colorOf, onToggle, onOnly, onZoom, onStyle, onEdit, onRemove } = props;
  const folders = new Map<string, CustomMap[]>();
  for (const m of maps) {
    const k = m.groupName ?? "";
    folders.set(k, [...(folders.get(k) ?? []), m]);
  }
  const sorted = [...folders.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));

  const row = (m: CustomMap) => (
    <Group key={m.id} gap="xs" wrap="nowrap" align="flex-start">
      <Checkbox
        checked={isOn(m.id)}
        onChange={() => onToggle([m.id], !isOn(m.id))}
        aria-label={`Show ${m.name}`}
        mt={2}
      />
      {m.icon && m.icon !== "dot" ? (
        <Text c={colorOf(m)} fz={14} lh="18px" w={14} ta="center" mt={1}>
          {ICON_GLYPH[m.icon]}
        </Text>
      ) : (
        <ColorSwatch color={colorOf(m)} size={14} mt={3} />
      )}
      <Box style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" fw={600} truncate title={m.description ?? undefined}>
          {m.name}
        </Text>
        <Text size="xs" c="dimmed">
          {contentsOf(m)}
        </Text>
      </Box>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon variant="subtle" size="sm" aria-label={`${m.name} options`}>
            ⋯
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={() => onZoom(m)}>Zoom to it</Menu.Item>
          <Menu.Item onClick={() => onOnly(m.id)}>Show only this</Menu.Item>
          <Menu.Item onClick={() => onStyle(m)}>Style…</Menu.Item>
          <Menu.Item onClick={() => onEdit(m)}>Edit…</Menu.Item>
          <Menu.Divider />
          <Menu.Item onClick={() => onRemove(m.id)}>Take off the map</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );

  if (maps.length === 0)
    return (
      <Text size="xs" c="dimmed">
        None added yet. Pick some above, or right-click the map to add a place.
      </Text>
    );

  return (
    <Stack gap={6}>
      {sorted.map(([folder, items]) => {
        const on = items.filter((m) => isOn(m.id)).length;
        return (
          <Stack key={folder} gap={6}>
            {folder && (
              <Group gap="xs" wrap="nowrap" mt={4}>
                <Checkbox
                  size="xs"
                  checked={on === items.length}
                  indeterminate={on > 0 && on < items.length}
                  onChange={() =>
                    onToggle(
                      items.map((m) => m.id),
                      on < items.length,
                    )
                  }
                  aria-label={`Show all of ${folder}`}
                />
                <Text size="xs" fw={700} c="dimmed" tt="uppercase" truncate>
                  {folder}
                </Text>
              </Group>
            )}
            {items.map(row)}
          </Stack>
        );
      })}
    </Stack>
  );
}
