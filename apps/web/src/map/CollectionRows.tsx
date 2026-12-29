// The map's Collections section (docs/adr/0018-tracks-and-collections.md): the collections you've added,
// by folder: each collection with a show/hide tick and a menu; each folder a heading that folds away.
import { ActionIcon, Button, ColorSwatch, Menu, Stack, Text } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import type { Collection } from "@outside/shared";
import { formatCount } from "../lib/format";
import { PanelHeading, PanelRow } from "../layout/SidePanel";
import { MarkerBadge } from "../collections/markerIcons";

/** "12 places · 3 notes · 2 lines · 1 area". */
export function contentsOf(t: Collection): string {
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

export function CollectionRows(props: {
  /** The collections added to the panel, shown or not. */
  collections: Collection[];
  isOn: (id: string) => boolean;
  /** The colour each is drawn in. */
  colorOf: (m: Collection) => string;
  onToggle: (ids: string[], on: boolean) => void;
  onOnly: (id: string) => void;
  onZoom: (m: Collection) => void;
  onStyle: (m: Collection) => void;
  onEdit: (m: Collection) => void;
  onRemove: (id: string) => void;
}) {
  const { collections, isOn, colorOf, onToggle, onOnly, onZoom, onStyle, onEdit, onRemove } = props;
  // Folders folded away in this browser.
  const [closed, setClosed] = useLocalStorage<Record<string, boolean>>({
    key: "outside.map.foldersClosed",
    defaultValue: {},
  });
  const folders = new Map<string, Collection[]>();
  for (const m of collections) {
    const k = m.folderName ?? "";
    folders.set(k, [...(folders.get(k) ?? []), m]);
  }
  const sorted = [...folders.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));

  const row = (m: Collection) => (
    <PanelRow
      key={m.id}
      checked={isOn(m.id)}
      onToggle={() => onToggle([m.id], !isOn(m.id))}
      label={`Show ${m.name}`}
      mark={
        m.icon && m.icon !== "dot" ? (
          <MarkerBadge icon={m.icon} color={colorOf(m)} size={18} />
        ) : (
          <ColorSwatch color={colorOf(m)} size={14} />
        )
      }
      title={
        <Text size="sm" fw={600} truncate title={m.description ?? undefined}>
          {m.name}
        </Text>
      }
      detail={
        <Text size="xs" c="dimmed" truncate>
          {contentsOf(m)}
        </Text>
      }
      menu={
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`${m.name} options`}>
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
      }
    />
  );

  if (collections.length === 0)
    return (
      <Text size="xs" c="dimmed">
        None added yet. Pick some above, or right-click the map to add a place.
      </Text>
    );

  return (
    <Stack gap={8}>
      {sorted.map(([folder, items]) => {
        const on = items.filter((m) => isOn(m.id)).length;
        const isClosed = folder !== "" && closed[folder] === true;
        return (
          <Stack key={folder} gap={8} mt={folder ? 4 : 0}>
            {folder && (
              // A folder is a heading, not another tickbox: fold it away, or show / hide all of it.
              <PanelHeading
                minor
                open={!isClosed}
                onToggle={() => setClosed({ ...closed, [folder]: !isClosed })}
                title={folder}
                note={`${on} of ${items.length} on`}
                extra={
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    onClick={() =>
                      onToggle(
                        items.map((m) => m.id),
                        on < items.length,
                      )
                    }>
                    {on < items.length ? "Show all" : "Hide all"}
                  </Button>
                }
              />
            )}
            {!isClosed && items.map(row)}
          </Stack>
        );
      })}
    </Stack>
  );
}
