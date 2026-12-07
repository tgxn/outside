// Everything that can go on a map, grouped and searchable (docs/16-maps-and-library.md#library).
// The caller decides what each entry's action is (add to a given map, or "Add to map ▸").
import { Badge, ColorSwatch, Group, Loader, Paper, Stack, Text, TextInput, Title } from "@mantine/core";
import type { AddMapItemRequest, LibraryResponse } from "@outside/shared";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { api, qk } from "../api";
import { formatCount } from "../format";

export const PLACE_SOURCE_LABELS: Record<string, string> = {
  manual: "My places",
  "google-visit": "Google visited places",
  "google-saved": "Google saved places",
  "google-labeled": "Google labeled places",
  "google-review": "Google reviews",
  kml: "My Maps pins",
  "owntracks-waypoint": "OwnTracks regions",
  "ha-zone": "Home Assistant zones",
};

export interface LibraryEntry {
  key: string;
  section: "Visits & trips" | "Layers" | "Place lists" | "Places by source" | "Your content";
  item: AddMapItemRequest;
  name: string;
  detail: string;
  color?: string;
}

export function libraryEntries(lib: LibraryResponse): LibraryEntry[] {
  const out: LibraryEntry[] = [
    {
      key: "own",
      section: "Your content",
      item: { kind: "own_content" },
      name: "My places & notes",
      detail: "Everything you add on the web or the phone",
    },
  ];
  // Tracks aren't added to maps: the personal map's timelines show every track you can read
  // (docs/adr/0017-timelines-on-the-personal-map.md). Their visits & trips can still go on any map.
  for (const t of lib.tracks) {
    out.push({
      key: `segments:${t.id}`,
      section: "Visits & trips",
      item: { kind: "segments", refId: t.id },
      name: `${t.name}: visits & trips`,
      detail: "Stays and journeys for the day you're viewing",
      color: t.color,
    });
  }
  for (const l of lib.layers) {
    out.push({
      key: `layer:${l.id}`,
      section: "Layers",
      item: { kind: "layer", refId: l.id },
      name: l.name,
      detail: `${formatCount(l.featureCount)} features${l.importId ? " · imported" : ""}`,
    });
  }
  for (const g of lib.tagGroups) {
    out.push({
      key: `group:${g.id}`,
      section: "Place lists",
      item: { kind: "tag_group", refId: g.id },
      name: `${g.name} (all)`,
      detail: `${formatCount(g.placeCount)} places`,
    });
  }
  for (const t of lib.tags) {
    out.push({
      key: `tag:${t.id}`,
      section: "Place lists",
      item: { kind: "tag", refId: t.id },
      name: t.groupName ? `${t.groupName} ▸ ${t.name}` : t.name,
      detail: `${formatCount(t.placeCount)} places`,
    });
  }
  for (const s of lib.placeSources) {
    out.push({
      key: `source:${s.source}`,
      section: "Places by source",
      item: { kind: "own_content", params: { source: s.source } },
      name: PLACE_SOURCE_LABELS[s.source] ?? s.source,
      detail: `${formatCount(s.count)} places`,
    });
  }
  return out;
}

const SECTIONS: LibraryEntry["section"][] = [
  "Your content",
  "Visits & trips",
  "Layers",
  "Place lists",
  "Places by source",
];

export function LibraryBrowser({
  action,
  hideSections = [],
}: {
  action: (entry: LibraryEntry) => ReactNode;
  hideSections?: LibraryEntry["section"][];
}) {
  const lib = useQuery({ queryKey: qk.library, queryFn: () => api.library() });
  const [q, setQ] = useState("");
  const entries = useMemo(
    () => (lib.data ? libraryEntries(lib.data) : []).filter((e) => !hideSections.includes(e.section)),
    [lib.data, hideSections],
  );
  const shown = entries.filter((e) => !q || `${e.name} ${e.detail}`.toLowerCase().includes(q.toLowerCase()));

  if (lib.isLoading) return <Loader size="sm" />;
  return (
    <Stack gap="md">
      <TextInput placeholder="Search tracks, layers, lists…" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
      {SECTIONS.map((section) => {
        const rows = shown.filter((e) => e.section === section);
        if (rows.length === 0) return null;
        return (
          <Stack key={section} gap={6}>
            <Group gap="xs">
              <Title order={6}>{section}</Title>
              <Badge size="xs" variant="light">
                {rows.length}
              </Badge>
            </Group>
            <Paper withBorder>
              {rows.map((e, i) => (
                <Group
                  key={e.key}
                  justify="space-between"
                  wrap="nowrap"
                  px="sm"
                  py={6}
                  style={{ borderTop: i ? "1px solid var(--mantine-color-default-border)" : undefined }}>
                  <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                    {e.color && <ColorSwatch color={e.color} size={12} />}
                    <div style={{ minWidth: 0 }}>
                      <Text size="sm" fw={600} truncate>
                        {e.name}
                      </Text>
                      <Text size="xs" c="dimmed" truncate>
                        {e.detail}
                      </Text>
                    </div>
                  </Group>
                  {action(e)}
                </Group>
              ))}
            </Paper>
          </Stack>
        );
      })}
      {shown.length === 0 && (
        <Text size="sm" c="dimmed">
          Nothing matches.
        </Text>
      )}
    </Stack>
  );
}
