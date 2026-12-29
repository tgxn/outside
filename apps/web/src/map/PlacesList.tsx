// The places and notes of the collections on the map that are on screen, for the right-hand panel: search,
// when each is from, and click one to fly to it and open its popup (where its collections and style can be
// changed).
import { Anchor, Box, Group, Stack, Text, TextInput } from "@mantine/core";
import type { MarkerIcon } from "@outside/shared";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useUser } from "../auth/session";
import { formatCount, formatDateTime } from "../lib/format";
import { MarkerBadge } from "../collections/markerIcons";
import { placeWhen, sourceLabel } from "../collections/PlaceDetails";
import { NEUTRAL_GREY } from "../lib/colors";

/** A collection that's on. */
export interface ListedCollection {
  id: string;
  name: string;
  color: string | null;
  icon: MarkerIcon | null;
}

/** A place or note of the collections that are on. */
export interface ListedPlace {
  id: string;
  lon: number;
  lat: number;
  props: Record<string, unknown>;
  /** The shown collections it's in. */
  collections: ListedCollection[];
}

const num = (v: unknown) => (typeof v === "number" ? v : null);

/** "Saved 3 Mar 2021, 14:05 · Google saved places", or a note's own time. */
function whenOf(p: ListedPlace, tz: string): string | null {
  const ts = num(p.props.ts);
  if (p.props.kind === "note") return ts !== null ? `Note · ${formatDateTime(ts, tz)}` : "Note";
  const source = String(p.props.source ?? "manual");
  const when = placeWhen(source, ts, num(p.props.createdAt), tz);
  return [when, sourceLabel(source)].filter(Boolean).join(" · ");
}

type Sort = "name" | "newest";

export function PlacesList({
  places,
  total,
  collections,
  loading,
  onPick,
}: {
  /** Those on screen. */
  places: ListedPlace[];
  /** How many the shown collections have in all, on screen or not. */
  total: number;
  collections: ListedCollection[];
  loading: boolean;
  onPick: (p: ListedPlace) => void;
}) {
  const tz = useUser().timezone;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const text = (p: ListedPlace, k: string) => String(p.props[k] ?? "").toLowerCase();
    const time = (p: ListedPlace) => num(p.props.ts) ?? num(p.props.createdAt) ?? 0;
    return places
      .filter((p) => !q || text(p, "name").includes(q) || text(p, "description").includes(q))
      .sort((a, b) =>
        sort === "newest" ? time(b) - time(a) : String(a.props.name ?? "").localeCompare(String(b.props.name ?? "")),
      );
  }, [places, query, sort]);

  if (collections.length === 0)
    return (
      <Text size="sm" c="dimmed">
        Tick a collection under <b>Collections</b> to see its places and notes here.
      </Text>
    );

  return (
    <Stack gap={6}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" truncate>
          {collections.length === 1 ? collections[0]!.name : `${collections.length} collections`} ·{" "}
          {loading
            ? "…"
            : places.length < total
              ? `${formatCount(places.length)} of ${formatCount(total)} in view`
              : `${formatCount(total)} places & notes`}
        </Text>
        <Anchor component={Link} to="/collections" size="xs">
          Manage
        </Anchor>
      </Group>
      <Group gap={6} wrap="nowrap">
        <TextInput
          size="xs"
          placeholder="Search those in view"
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
          <Box key={p.id} className="hover-row" px={6} py={5} style={{ cursor: "pointer" }} onClick={() => onPick(p)}>
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm" truncate>
                {p.props.name ? String(p.props.name) : p.props.kind === "note" ? "Note" : "Place"}
              </Text>
              <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
                {p.collections.map((t) => (
                  <span key={t.id} title={t.name}>
                    <MarkerBadge icon={t.icon ?? "dot"} color={t.color ?? NEUTRAL_GREY} size={14} />
                  </span>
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
            {places.length
              ? "Nothing in view matches."
              : total
                ? "None of these are in view. Pan or zoom out to find them."
                : "These collections have no places or notes."}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
