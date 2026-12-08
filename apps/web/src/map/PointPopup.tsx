// What the map shows about a point: a hover card (from the loaded data, instant) and, on click, the
// full popup (GET /points/detail). Also the popup for overlays (visits & trips, layers, places).
import { Anchor, Box, Divider, Group, Loader, Stack, Text } from "@mantine/core";
import { dayKey, type PointDetail, type Track } from "@outside/shared";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { api, errorMessage } from "../api";
import { formatDistance } from "../format";
import { modeInfo } from "./activity";
import type { ColorBy, Snap } from "./trackColor";

const dateTime = (ms: number, tz: string, seconds = true) =>
  new Date(ms).toLocaleString(undefined, {
    timeZone: tz,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });
const hm = (ms: number, tz: string) =>
  new Date(ms).toLocaleTimeString(undefined, { timeZone: tz, hour: "2-digit", minute: "2-digit" });

function span(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.round(h / 24)} days`;
}

const kmh = (mps: number) => `${(mps * 3.6).toFixed(1)} km/h`;
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const label = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <Group gap={6} wrap="nowrap" align="flex-start">
      <Text size="xs" c="dimmed" w={78} style={{ flexShrink: 0 }}>
        {k}
      </Text>
      <Text size="xs" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {children}
      </Text>
    </Group>
  );
}

function Heading({ track, ts, tz }: { track: Track | undefined; ts: number; tz: string }) {
  return (
    <Stack gap={0}>
      <Group gap={6} wrap="nowrap">
        <Box w={10} h={10} style={{ borderRadius: "50%", background: track?.color ?? "#868e96", flexShrink: 0 }} />
        <Text size="sm" fw={700} truncate>
          {track?.name ?? "Track"}
        </Text>
      </Group>
      <Text size="xs">{dateTime(ts, tz)}</Text>
    </Stack>
  );
}

/** The value the line is coloured by, first and in bold (the line's colour already shows the band). */
function Headline({ snap, colorBy }: { snap: Snap; colorBy: ColorBy }) {
  if (colorBy === "track") return null;
  const text =
    colorBy === "speed"
      ? snap.speed !== null
        ? `${snap.speed.toFixed(1)} km/h`
        : "No speed here"
      : colorBy === "elevation"
        ? snap.alt !== null
          ? `${Math.round(snap.alt)} m altitude`
          : "No altitude here"
        : modeInfo(snap.mode ?? "unknown").label;
  return (
    <Text size="sm" fw={700}>
      {text}
    </Text>
  );
}

/** Shown while hovering a track: what the loaded data already knows. */
export function HoverCard({
  snap,
  track,
  tz,
  colorBy = "track",
}: {
  snap: Snap;
  track: Track | undefined;
  tz: string;
  colorBy?: ColorBy;
}) {
  const p = snap.point;
  // Processed points carry whether they were moving or at a stay.
  const state = (p as { state?: string } | null)?.state;
  return (
    <Stack gap={2} miw={190}>
      <Heading track={track} ts={snap.ts} tz={tz} />
      <Headline snap={snap} colorBy={colorBy} />
      {snap.mode && colorBy !== "activity" && <Row k="Activity">{modeInfo(snap.mode).label}</Row>}
      {snap.speed !== null && colorBy !== "speed" && <Row k="Speed">{snap.speed.toFixed(1)} km/h</Row>}
      {snap.alt !== null && colorBy !== "elevation" && <Row k="Altitude">{Math.round(snap.alt)} m</Row>}
      {p?.acc !== null && p?.acc !== undefined && <Row k="Accuracy">± {Math.round(p.acc)} m</Row>}
      {p?.batt !== null && p?.batt !== undefined && <Row k="Battery">{p.batt}%</Row>}
      {state && <Row k="State">{state}</Row>}
      <Text size="xs" c="dimmed" mt={2}>
        Click for everything about this point
      </Text>
    </Stack>
  );
}

/** The pinned popup: everything the server knows about the point. */
export function PointPopup({ snap, track, tz }: { snap: Snap; track: Track | undefined; tz: string }) {
  const detail = useQuery({
    queryKey: ["point-detail", snap.trackId, snap.ts],
    queryFn: () => api.pointDetail({ track: snap.trackId, ts: snap.ts }),
  });
  const d = detail.data;
  return (
    <Stack gap={6} w={300}>
      <Heading track={track} ts={d?.ts ?? snap.ts} tz={tz} />
      {detail.isLoading && <Loader size="xs" />}
      {detail.error && (
        <Text size="xs" c="red">
          {errorMessage(detail.error)}
        </Text>
      )}
      {d && <Details d={d} tz={tz} />}
      {track && (
        <Anchor
          size="xs"
          component={Link}
          to={`/tracks/${snap.trackId}/processing?day=${dayKey(d?.ts ?? snap.ts, tz)}`}>
          Open this day in the processing editor →
        </Anchor>
      )}
    </Stack>
  );
}

function Details({ d, tz }: { d: PointDetail; tz: string }) {
  const r = d.raw;
  const implied = d.prev && d.prev.dtMs > 0 ? `${((d.prev.distM / (d.prev.dtMs / 1000)) * 3.6).toFixed(1)} km/h` : null;
  const delay = d.import ? null : r.receivedAt - d.ts;
  const extra = { ...(r.extra ?? {}), ...(r.metrics ?? {}) };
  return (
    <Stack gap={6}>
      <Stack gap={1}>
        <Row k="Position">
          {r.lat.toFixed(6)}, {r.lon.toFixed(6)}
        </Row>
        {r.acc !== null && <Row k="Accuracy">± {Math.round(r.acc)} m</Row>}
        {r.alt !== null && (
          <Row k="Altitude">
            {Math.round(r.alt)} m{r.vacc !== null ? ` (± ${Math.round(r.vacc)} m)` : ""}
          </Row>
        )}
      </Stack>

      <Divider />
      <Stack gap={1}>
        {r.spd !== null && <Row k="Speed">{kmh(r.spd)} reported</Row>}
        {implied && <Row k={r.spd !== null ? "" : "Speed"}>{implied} from the previous fix</Row>}
        {r.brg !== null && (
          <Row k="Heading">
            {Math.round(r.brg)}° {compass(r.brg)}
          </Row>
        )}
        {r.act && (
          <Row k="Activity">
            {label(r.act)}
            {r.actConf !== null ? ` (${r.actConf}%)` : ""}
          </Row>
        )}
        {d.prev && (
          <Row k="Previous fix">
            {span(d.prev.dtMs)} before · {formatDistance(d.prev.distM)} away
          </Row>
        )}
        {d.next && (
          <Row k="Next fix">
            {span(d.next.dtMs)} after · {formatDistance(d.next.distM)} away
          </Row>
        )}
      </Stack>

      {d.segment && (
        <>
          <Divider />
          <Row k={d.segment.kind === "stay" ? "Visit" : "Trip"}>
            {d.segment.kind === "stay"
              ? (d.segment.placeName ?? "Unnamed place")
              : label(d.segment.mode ?? "moving") +
                (d.segment.distanceM ? ` · ${formatDistance(d.segment.distanceM)}` : "")}
            {" · "}
            {hm(d.segment.startTs, tz)}–{hm(d.segment.endTs, tz)} ({span(d.segment.endTs - d.segment.startTs)})
            <Text span size="xs" c="dimmed">
              {d.segment.source === "pipeline" ? " · found by processing" : " · Google Timeline"}
            </Text>
          </Row>
        </>
      )}

      <Divider />
      <Stack gap={1}>
        {d.processed ? (
          <Row k="Cleaning">
            Kept{d.processed.state ? `, ${d.processed.state}` : ""}
            {d.processed.shiftM >= 1 ? ` · moved ${formatDistance(d.processed.shiftM)}` : ""}
          </Row>
        ) : (
          <Row k="Cleaning">{d.flags.length ? "Dropped" : "Not processed yet"}</Row>
        )}
        {d.flags.map((f) => (
          <Row key={`${f.stage}:${f.flag}`} k="">
            {label(f.flag)} ({f.stage})
          </Row>
        ))}
      </Stack>

      <Divider />
      <Stack gap={1}>
        {r.src && <Row k="Source">{r.src}</Row>}
        {r.batt !== null && (
          <Row k="Battery">
            {r.batt}%{r.chg ? ", charging" : ""}
          </Row>
        )}
        {r.net && <Row k="Network">{r.net}</Row>}
        {d.import ? (
          <Row k="Imported">
            {d.import.label} · {dateTime(d.import.createdAt, tz, false)}
          </Row>
        ) : (
          <Row k="Uploaded">
            {dateTime(r.receivedAt, tz, false)}
            {delay !== null && delay > 60_000 ? ` (${span(delay)} later)` : ""}
          </Row>
        )}
        {Object.entries(extra).map(([k, v]) => (
          <Row key={k} k={k}>
            {typeof v === "object" ? JSON.stringify(v) : String(v)}
          </Row>
        ))}
      </Stack>
    </Stack>
  );
}

/** Shown while hovering a place, visit, trip or map feature: the gist; a click opens OverlayDetails. */
export function OverlayHoverCard({
  props,
  tz,
  trackName,
}: {
  props: Record<string, unknown>;
  tz: string;
  trackName?: string;
}) {
  const str = (k: string) => (typeof props[k] === "string" && props[k] !== "" ? (props[k] as string) : null);
  const start = typeof props.startTs === "number" ? props.startTs : null;
  const end = typeof props.endTs === "number" ? props.endTs : null;
  const kind = str("kind");
  const isSegment = start !== null && end !== null && (kind === "stay" || kind === "move");
  const sub = isSegment ? [kind === "stay" ? "Visit" : "Trip", trackName].filter(Boolean).join(" · ") : str("folder");
  return (
    <Stack gap={2} miw={160}>
      <Text size="sm" fw={700}>
        {isSegment && kind === "move" ? label(str("name") ?? "Trip") : (str("name") ?? "Feature")}
      </Text>
      {sub && (
        <Text size="xs" c="dimmed">
          {sub}
        </Text>
      )}
      {isSegment && (
        <Text size="xs">
          {hm(start, tz)}–{hm(end, tz)} · {span(end - start)}
        </Text>
      )}
      <Text size="xs" c="dimmed" mt={2}>
        Click for details
      </Text>
    </Stack>
  );
}

/** Shown while hovering a live position dot. */
export function LiveHoverCard({ track, ts, tz }: { track: Track | undefined; ts: number; tz: string }) {
  return (
    <Stack gap={2} miw={160}>
      <Heading track={track} ts={ts} tz={tz} />
      <Text size="xs" c="dimmed">
        Live · {span(Date.now() - ts)} ago
      </Text>
    </Stack>
  );
}

/** Visits & trips, and collections' places, notes, lines and areas: every property worth showing. */
export function OverlayDetails({
  props,
  tz,
  trackName,
}: {
  props: Record<string, unknown>;
  tz: string;
  trackName?: string;
}) {
  const str = (k: string) => (typeof props[k] === "string" && props[k] !== "" ? (props[k] as string) : null);
  const num = (k: string) => (typeof props[k] === "number" ? (props[k] as number) : null);
  const start = num("startTs");
  const end = num("endTs");
  const kind = str("kind");
  const dist = num("distanceM");
  const isSegment = start !== null && end !== null && (kind === "stay" || kind === "move");
  const custom = kind === "place" || kind === "note" || kind === "feature";
  const hidden = new Set([
    "name",
    "kind",
    "startTs",
    "endTs",
    "distanceM",
    "color",
    "icon",
    "overlay",
    "folder",
    "description",
    "styleColor",
    "styleIcon",
    "styleSize",
    "styleOpacity",
    "styleWidth",
    // A collection's places, notes, lines and areas show these in their own section (ItemActions).
    ...(custom ? ["id", "collectionIds", "collectionId", "source", "ts", "createdAt", "title"] : []),
  ]);
  const others = Object.entries(props).filter(
    ([k, v]) => !hidden.has(k) && v !== null && v !== "" && (typeof v === "string" || typeof v === "number"),
  );
  return (
    <Stack gap={4} maw={300}>
      <Text size="sm" fw={700}>
        {isSegment && kind === "move" ? label(str("name") ?? "Trip") : (str("name") ?? "Feature")}
      </Text>
      {isSegment && (
        <Text size="xs" c="dimmed">
          {kind === "stay" ? "Visit" : "Trip"} · Google Timeline{trackName ? ` · ${trackName}` : ""}
        </Text>
      )}
      {kind === "note" && num("ts") !== null && (
        <Text size="xs" c="dimmed">
          Note · {dateTime(num("ts")!, tz, false)}
        </Text>
      )}
      {str("folder") && (
        <Text size="xs" c="dimmed">
          {str("folder")}
        </Text>
      )}
      {isSegment && (
        <Stack gap={1}>
          <Row k="From">{dateTime(start, tz, false)}</Row>
          <Row k="To">{dateTime(end, tz, false)}</Row>
          <Row k="Duration">{span(end - start)}</Row>
          {dist !== null && <Row k="Distance">{formatDistance(dist)}</Row>}
          {dist !== null && end > start && (
            <Row k="Avg speed">{((dist / ((end - start) / 1000)) * 3.6).toFixed(1)} km/h</Row>
          )}
        </Stack>
      )}
      {!isSegment && dist !== null && <Row k="Distance">{formatDistance(dist)}</Row>}
      {str("description") && (
        <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>
          {str("description")}
        </Text>
      )}
      {others.length > 0 && (
        <Stack gap={1}>
          {others.map(([k, v]) => (
            <Row key={k} k={label(k)}>
              {String(v)}
            </Row>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
