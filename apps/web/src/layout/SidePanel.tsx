// Panels docked to the screen's left or right edge, beside the map (not over it). Each can be
// minimised to a slim strip; sections inside collapse to one line. Both remember their state.
import { ActionIcon, Box, Group, ScrollArea, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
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
      <Group justify="space-between" wrap="nowrap" px="sm" py={6} style={{ borderBottom: BORDER }}>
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
      <ScrollArea style={{ flex: 1 }} type="auto">
        <Box p="sm">{children}</Box>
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
    <Stack gap={6}>
      <Group justify="space-between" wrap="nowrap" gap={4}>
        <UnstyledButton onClick={() => setOpen(!open)} style={{ flex: 1, minWidth: 0 }} aria-expanded={open}>
          <Group gap={6} wrap="nowrap">
            <Text size="xs" c="dimmed" w={10}>
              {open ? "▾" : "▸"}
            </Text>
            <Text size="xs" fw={700} c="dimmed" tt="uppercase" style={{ flexShrink: 0 }}>
              {title}
            </Text>
            {!open && summary && (
              <Text size="xs" c="dimmed" truncate>
                {summary}
              </Text>
            )}
          </Group>
        </UnstyledButton>
        {extra}
      </Group>
      {open && children}
    </Stack>
  );
}
