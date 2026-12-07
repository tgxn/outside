// Panels docked to the screen's left or right edge, beside the map (not over it). Each can be
// minimised to a slim strip; sections inside collapse to one line. Both remember their state.
import { ActionIcon, Box, Checkbox, Group, ScrollArea, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import type { ReactNode } from "react";

const BORDER = "1px solid var(--mantine-color-default-border)";

export function SidePanel({
  side,
  title,
  id,
  width = 330,
  extra,
  children,
}: {
  side: "left" | "right";
  title: string;
  /** Remembers open/minimised per panel. */
  id: string;
  width?: number;
  /** Buttons in the panel's header, before the minimise button. */
  extra?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useLocalStorage<boolean>({ key: `outside.panel.${id}`, defaultValue: true });
  const edge = side === "left" ? { borderRight: BORDER } : { borderLeft: BORDER };
  const shell = { flexShrink: 0, background: "var(--mantine-color-body)", zIndex: 3, ...edge };

  if (!open)
    return (
      <Stack w={34} align="center" gap={8} pt={8} style={shell}>
        <Tooltip label={`Show ${title.toLowerCase()}`} position={side === "left" ? "right" : "left"}>
          <ActionIcon variant="subtle" onClick={() => setOpen(true)} aria-label={`Show ${title}`}>
            {side === "left" ? "»" : "«"}
          </ActionIcon>
        </Tooltip>
        <UnstyledButton onClick={() => setOpen(true)}>
          <Text size="xs" fw={700} c="dimmed" tt="uppercase" style={{ writingMode: "vertical-rl" }}>
            {title}
          </Text>
        </UnstyledButton>
      </Stack>
    );

  return (
    <Box w={width} style={{ ...shell, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <Group justify="space-between" wrap="nowrap" px="md" py={6} style={{ borderBottom: BORDER }}>
        <Text size="xs" fw={700} c="dimmed" tt="uppercase">
          {title}
        </Text>
        <Group gap={2} wrap="nowrap">
          {extra}
          <Tooltip label={`Hide ${title.toLowerCase()}`}>
            <ActionIcon
              size="sm"
              variant="subtle"
              color="gray"
              onClick={() => setOpen(false)}
              aria-label={`Hide ${title}`}>
              {side === "left" ? "«" : "»"}
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      {/* The scrollbar gets its own room, so nothing at the right edge sits under it. */}
      <ScrollArea style={{ flex: 1 }} type="auto" offsetScrollbars="present" scrollbarSize={8}>
        <Box px="md" py="sm">
          {children}
        </Box>
      </ScrollArea>
    </Box>
  );
}

/** A collapsible section: the header (title, a one-line summary when collapsed, extra buttons) toggles it. */
export function PanelSection({
  id,
  title,
  summary,
  extra,
  children,
}: {
  id: string;
  title: string;
  summary?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useLocalStorage<boolean>({ key: `outside.section.${id}`, defaultValue: true });
  return (
    <Stack gap="sm">
      <PanelHeading
        open={open}
        onToggle={() => setOpen(!open)}
        title={title}
        note={!open ? summary : undefined}
        extra={extra}
      />
      {open && children}
    </Stack>
  );
}

/**
 * A heading in a panel (a section, or a folder inside one): a fold chevron over the rows' tick column,
 * the title over their colour marks, an optional note, and actions at the right.
 */
export function PanelHeading({
  open,
  onToggle,
  title,
  note,
  extra,
  minor = false,
}: {
  open: boolean;
  onToggle: () => void;
  title: ReactNode;
  note?: ReactNode;
  extra?: ReactNode;
  /** A folder: quieter than a section's heading. */
  minor?: boolean;
}) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" mih={24}>
      <UnstyledButton onClick={onToggle} style={{ flex: 1, minWidth: 0 }} aria-expanded={open}>
        <Group gap={10} wrap="nowrap">
          <Text size="xs" c="dimmed" w={20} ta="center" style={{ flexShrink: 0 }}>
            {open ? "▾" : "▸"}
          </Text>
          <Text size="xs" fw={minor ? 600 : 700} c="dimmed" tt="uppercase" truncate style={{ flexShrink: 0 }}>
            {title}
          </Text>
          {note && (
            <Text size="xs" c="dimmed" truncate>
              {note}
            </Text>
          )}
        </Group>
      </UnstyledButton>
      {extra}
    </Group>
  );
}

/**
 * One row of a panel list on a fixed grid, so every row lines up: a tick, a colour mark, a name with a
 * detail line, and a menu. Tick, mark and menu centre on the name's line.
 */
export function PanelRow({
  checked,
  onToggle,
  label,
  mark,
  title,
  detail,
  menu,
}: {
  checked: boolean;
  onToggle: () => void;
  /** What the tick does, for screen readers. */
  label: string;
  mark: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  menu?: ReactNode;
}) {
  return (
    <div className="panel-row">
      <Checkbox checked={checked} onChange={onToggle} aria-label={label} className="panel-row-tick" />
      <span className="panel-row-mark">{mark}</span>
      <div style={{ minWidth: 0 }}>
        {title}
        {detail}
      </div>
      <span className="panel-row-menu">{menu}</span>
    </div>
  );
}
