// A place's provenance: where it came from and when the source says it was saved, plus (on demand)
// everything the source said about it, kept whole by the importer.
import { Anchor, Group, Loader, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { useUser } from "../auth";
import { PLACE_SOURCE_LABELS } from "../library/LibraryBrowser";

/** "Saved" / "Reviewed" / "Labelled" / "Created", by source. */
const VERB: Record<string, string> = { "google-review": "Reviewed", "google-labeled": "Labelled", manual: "Added" };

export const sourceLabel = (source: string) => PLACE_SOURCE_LABELS[source] ?? source;

export function formatDate(ms: number, tz: string): string {
  return new Date(ms).toLocaleDateString(undefined, { timeZone: tz, day: "numeric", month: "short", year: "numeric" });
}

/** Nested source records as `a.b[0].c: value` rows (only leaves with something in them). */
export function flatten(v: unknown, prefix = "", out: [string, string][] = []): [string, string][] {
  if (v === null || v === undefined || v === "") return out;
  if (Array.isArray(v)) v.forEach((x, i) => flatten(x, `${prefix}[${i}]`, out));
  else if (typeof v === "object")
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) flatten(x, prefix ? `${prefix}.${k}` : k, out);
  else out.push([prefix, String(v)]);
  return out;
}

export function PlaceDetails({ id, source, ts }: { id: string; source: string; ts: number | null }) {
  const tz = useUser().timezone;
  const [open, setOpen] = useState(false);
  const detail = useQuery({ queryKey: ["place-detail", id], queryFn: () => api.managePlaces.get(id), enabled: open });
  const rows = detail.data
    ? [
        ...flatten(detail.data.details),
        ...flatten(detail.data.externalIds, "ids"),
        ["imported", formatDate(detail.data.createdAt, tz)] as [string, string],
      ]
    : [];
  return (
    <Stack gap={2}>
      <Group gap={6}>
        <Text size="xs" c="dimmed">
          {ts !== null ? `${VERB[source] ?? "Saved"} ${formatDate(ts, tz)} · ` : ""}
          {sourceLabel(source)}
        </Text>
        <Anchor size="xs" component="button" onClick={() => setOpen((o) => !o)}>
          {open ? "Hide details" : "Details"}
        </Anchor>
      </Group>
      {open && detail.isLoading && <Loader size="xs" />}
      {open && detail.data && (
        <Stack gap={1} mah={220} style={{ overflowY: "auto" }}>
          {rows.length === 0 && (
            <Text size="xs" c="dimmed">
              Nothing more is known about this place.
            </Text>
          )}
          {rows.map(([k, v]) => (
            <Group key={k} gap={6} wrap="nowrap" align="flex-start">
              <Text size="xs" c="dimmed" w={110} style={{ flexShrink: 0, overflowWrap: "anywhere" }}>
                {k}
              </Text>
              <Text size="xs" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                {v}
              </Text>
            </Group>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
