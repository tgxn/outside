// A place's provenance and metadata: where it came from, when the source says it was saved (or when it
// was added), and everything the source said about it, kept whole by the importer.
import { Anchor, Group, Loader, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { useUser } from "../auth";
import { formatDateTime } from "../format";

export const PLACE_SOURCE_LABELS: Record<string, string> = {
  manual: "Added by you",
  "google-visit": "Google visited places",
  "google-saved": "Google saved places",
  "google-labeled": "Google labeled places",
  "google-review": "Google reviews",
  kml: "My Maps",
  geojson: "GeoJSON file",
  gpx: "GPX file",
  "owntracks-waypoint": "OwnTracks regions",
  "ha-zone": "Home Assistant zones",
};

/** What the source's time means, by source. */
const VERB: Record<string, string> = { "google-review": "Reviewed", "google-labeled": "Labelled" };

export const sourceLabel = (source: string) => PLACE_SOURCE_LABELS[source] ?? source;

export function formatDate(ms: number, tz: string): string {
  return new Date(ms).toLocaleDateString(undefined, { timeZone: tz, day: "numeric", month: "short", year: "numeric" });
}

/** "Saved 3 Mar 2021, 14:05" (the source's own time) or "Added 7 Dec 2026, 09:12". */
export function placeWhen(source: string, ts: number | null, createdAt: number | null, tz: string): string | null {
  if (ts !== null) return `${VERB[source] ?? "Saved"} ${formatDateTime(ts, tz)}`;
  if (createdAt !== null) return `${source === "manual" ? "Added" : "Imported"} ${formatDateTime(createdAt, tz)}`;
  return null;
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

export function MetaRows({ rows }: { rows: [string, string][] }) {
  return (
    <Stack gap={1} mah={220} style={{ overflowY: "auto" }}>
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
  );
}

export function PlaceDetails({
  id,
  source,
  ts,
  createdAt,
  defaultOpen = false,
}: {
  id: string;
  source: string;
  ts: number | null;
  createdAt: number | null;
  /** Show the metadata straight away (map popups) rather than behind "Details". */
  defaultOpen?: boolean;
}) {
  const tz = useUser().timezone;
  const [open, setOpen] = useState(defaultOpen);
  const detail = useQuery({ queryKey: ["place-detail", id], queryFn: () => api.managePlaces.get(id), enabled: open });
  const rows = detail.data
    ? [
        ...flatten(detail.data.details),
        ...flatten(detail.data.externalIds, "ids"),
        ["added", formatDateTime(detail.data.createdAt, tz)] as [string, string],
        ["edited", formatDateTime(detail.data.updatedAt, tz)] as [string, string],
      ]
    : [];
  const when = placeWhen(source, ts, createdAt, tz);
  return (
    <Stack gap={2}>
      <Group gap={6}>
        <Text size="xs" c="dimmed">
          {when ? `${when} · ` : ""}
          {sourceLabel(source)}
        </Text>
        <Anchor size="xs" component="button" onClick={() => setOpen((o) => !o)}>
          {open ? "Hide details" : "Details"}
        </Anchor>
      </Group>
      {open && detail.isLoading && <Loader size="xs" />}
      {open && detail.data && <MetaRows rows={rows} />}
    </Stack>
  );
}
