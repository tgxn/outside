// The places in the lists shown on the map, for the right-hand panel: search, and click one to fly to
// it and open its popup (where its lists can be changed).
import { Anchor, Box, Group, Stack, Text, TextInput } from "@mantine/core";
import type { MarkerIcon } from "@outside/shared";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useUser } from "../auth";
import { formatCount } from "../format";
import { ICON_GLYPH } from "../map/markers";
import { formatDate } from "./PlaceDetails";

/** A set of places on the map: a list, a group of lists, your own places. */
export interface ShownList {
  id: string;
  name: string;
  color: string | null;
  icon: MarkerIcon | null;
}

export interface ListPlace {
  id: string;
  lon: number;
  lat: number;
  props: Record<string, unknown>;
  /** The shown lists it's in. */
  lists: ShownList[];
}

/** The places of the lists on the map, for the right-hand panel: search, click one to fly to it. */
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
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const text = (p: ListPlace, k: string) => String(p.props[k] ?? "").toLowerCase();
    return places
      .filter((p) => !q || text(p, "name").includes(q) || text(p, "description").includes(q))
      .sort((a, b) => String(a.props.name ?? "").localeCompare(String(b.props.name ?? "")));
  }, [places, query]);

  if (lists.length === 0)
    return (
      <Text size="sm" c="dimmed">
        Tick a list under <b>Lists</b> to see its places here.
      </Text>
    );

  return (
    <Stack gap={6}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" truncate>
          {lists.length === 1 ? lists[0]!.name : `${lists.length} lists`} ·{" "}
          {loading ? "…" : `${formatCount(places.length)} places`}
        </Text>
        <Anchor component={Link} to="/places" size="xs">
          Manage
        </Anchor>
      </Group>
      <TextInput
        size="xs"
        placeholder="Search these places"
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
      />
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
                {p.props.name ? String(p.props.name) : "Place"}
              </Text>
              <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
                {p.lists.map((t) => (
                  <Text key={t.id} size="xs" c={t.color ?? "dimmed"} title={t.name}>
                    {t.icon ? ICON_GLYPH[t.icon] : "●"}
                  </Text>
                ))}
              </Group>
            </Group>
            {typeof p.props.savedTs === "number" && (
              <Text size="xs" c="dimmed">
                {formatDate(p.props.savedTs, tz)}
              </Text>
            )}
          </Box>
        ))}
        {!loading && shown.length === 0 && (
          <Text size="sm" c="dimmed" p="xs">
            {places.length ? "No places match." : "These lists are empty."}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
