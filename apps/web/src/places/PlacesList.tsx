// The places and notes of the custom maps on the map, for the right-hand panel: search, when each is from,
// and click one to fly to it and open its popup (where its custom maps and style can be changed).
import { Anchor, Box, Group, Stack, Text, TextInput } from "@mantine/core";
import type { MarkerIcon } from "@outside/shared";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useUser } from "../auth";
import { formatCount, formatDateTime } from "../format";
import { ICON_GLYPH } from "../map/markers";
import { placeWhen, sourceLabel } from "./PlaceDetails";

/** A custom map that's on. */
export interface ShownList {
  id: string;
  name: string;
  color: string | null;
  icon: MarkerIcon | null;
}

/** A place or note of the custom maps that are on. */
export interface ListPlace {
  id: string;
  lon: number;
  lat: number;
  props: Record<string, unknown>;
  /** The shown custom maps it's in. */
  lists: ShownList[];
}

const num = (v: unknown) => (typeof v === "number" ? v : null);

/** "Saved 3 Mar 2021, 14:05 · Google saved places", or a note's own time. */
function whenOf(p: ListPlace, tz: string): string | null {
  const ts = num(p.props.ts);
  if (p.props.kind === "note") return ts !== null ? `Note · ${formatDateTime(ts, tz)}` : "Note";
  const source = String(p.props.source ?? "manual");
  const when = placeWhen(source, ts, num(p.props.createdAt), tz);
  return [when, sourceLabel(source)].filter(Boolean).join(" · ");
}

type Sort = "name" | "newest";

export function PlacesList({
  places,
  lists,
  loading,
  onPick,
}: {
  places: ListPlace[];
  lists: ShownList[];
  loading: boolean;
  onPick: (p: ListPlace) => void;
}) {
  const tz = useUser().timezone;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const text = (p: ListPlace, k: string) => String(p.props[k] ?? "").toLowerCase();
    const time = (p: ListPlace) => num(p.props.ts) ?? num(p.props.createdAt) ?? 0;
    return places
      .filter((p) => !q || text(p, "name").includes(q) || text(p, "description").includes(q))
      .sort((a, b) =>
        sort === "newest" ? time(b) - time(a) : String(a.props.name ?? "").localeCompare(String(b.props.name ?? "")),
      );
  }, [places, query, sort]);

  if (lists.length === 0)
    return (
      <Text size="sm" c="dimmed">
        Tick a custom map under <b>Custom maps</b> to see its places and notes here.
      </Text>
    );

  return (
    <Stack gap={6}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" truncate>
          {lists.length === 1 ? lists[0]!.name : `${lists.length} custom maps`} ·{" "}
          {loading ? "…" : `${formatCount(places.length)} places & notes`}
        </Text>
        <Anchor component={Link} to="/custom-maps" size="xs">
          Manage
        </Anchor>
      </Group>
      <Group gap={6} wrap="nowrap">
        <TextInput
          size="xs"
          placeholder="Search these"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          style={{ flex: 1 }}
        />
        <Anchor size="xs" component="button" onClick={() => setSort(sort === "name" ? "newest" : "name")}>
          {sort === "name" ? "A–Z" : "Newest"}
        </Anchor>
      </Group>
      <Stack gap={0}>
        {shown.map((p) => (
          <Box
            key={p.id}
            className="map-picker-row"
            px={6}
            py={5}
            style={{ cursor: "pointer" }}
            onClick={() => onPick(p)}>
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm" truncate>
                {p.props.name ? String(p.props.name) : p.props.kind === "note" ? "Note" : "Place"}
              </Text>
              <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
                {p.lists.map((t) => (
                  <Text key={t.id} size="xs" c={t.color ?? "dimmed"} title={t.name}>
                    {t.icon ? ICON_GLYPH[t.icon] : "●"}
                  </Text>
                ))}
              </Group>
            </Group>
            <Text size="xs" c="dimmed" truncate>
              {whenOf(p, tz)}
            </Text>
          </Box>
        ))}
        {!loading && shown.length === 0 && (
          <Text size="sm" c="dimmed" p="xs">
            {places.length ? "Nothing matches." : "These custom maps have no places or notes."}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
