// Source timeline + grouping (docs/16-maps-and-library.md#import-grouping): one bar per source on a
// shared date axis, coloured by group. Sources in a group share one track; any source can be moved
// to another group, given its own track, or skipped.
import { Badge, Box, Group, Paper, Select, Stack, Text, Tooltip } from "@mantine/core";
import type { AnalysisSource, ImportAnalysis, Track } from "@outside/shared";
import { formatCount } from "../lib/format";
import { sampleColor } from "../lib/colors";
import { DAY_MS, dayOf } from "../lib/days";
import { TargetPicker, type TargetState } from "./targets";
import { NEUTRAL_GREY } from "../lib/colors";

export const OWN = "own";
export const SKIP = "skip";

export interface GroupingState {
  /** source key → group id, OWN or SKIP */
  assign: Record<string, string>;
  groupTargets: Record<string, TargetState>;
}

export function initialGrouping(a: ImportAnalysis): GroupingState {
  const assign: Record<string, string> = {};
  const groupTargets: Record<string, TargetState> = {};
  for (const s of a.sources) assign[s.key] = s.group ?? OWN;
  for (const g of a.groups ?? []) {
    const members = a.sources.filter((s) => s.group === g.id);
    // Re-import: reuse the track most of the group already lands on.
    const existing = members.map((m) => m.existingTrackId).find((id) => id);
    groupTargets[g.id] = existing
      ? { mode: "existing", name: g.label, trackId: existing }
      : { mode: "new", name: g.label, trackId: null };
  }
  return { assign, groupTargets };
}

const countDays = (runs: [number, number][] | undefined): number =>
  (runs ?? []).reduce((n, [a, b]) => n + b - a + 1, 0);

/** Days a source shares with the other members of a group. */
function overlapDays(source: AnalysisSource, others: AnalysisSource[]): number {
  const days = new Set<number>();
  for (const o of others) for (const [a, b] of o.dayRuns ?? []) for (let d = a; d <= b; d++) days.add(d);
  let n = 0;
  for (const [a, b] of source.dayRuns ?? []) for (let d = a; d <= b; d++) if (days.has(d)) n++;
  return n;
}

const year = (day: number) => new Date(day * DAY_MS).getUTCFullYear();

/** Runs merged at the bar's resolution, so a decade of data stays a few hundred boxes. */
function barRuns(runs: [number, number][] | undefined, minGap: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of runs ?? []) {
    const last = out[out.length - 1];
    if (last && a - last[1] <= minGap) last[1] = b;
    else out.push([a, b]);
  }
  return out;
}

export function GroupedSources({
  analysis,
  state,
  setState,
  tracks,
}: {
  analysis: ImportAnalysis;
  state: GroupingState;
  setState: (s: GroupingState) => void;
  tracks: Track[];
}) {
  const groups = analysis.groups ?? [];
  const groupIndex = new Map(groups.map((g, i) => [g.id, i]));
  const sources = [...analysis.sources].sort((a, b) => (a.from ?? 0) - (b.from ?? 0));
  const allRuns = sources.flatMap((s) => s.dayRuns ?? []);
  const start = Math.min(...allRuns.map((r) => r[0]));
  const end = Math.max(...allRuns.map((r) => r[1]));
  const span = Math.max(1, end - start + 1);
  const minGap = Math.ceil(span / 400);
  const colorOf = (assign: string | undefined) =>
    assign === SKIP
      ? "var(--mantine-color-gray-4)"
      : assign && groupIndex.has(assign)
        ? sampleColor(groupIndex.get(assign)!)
        : NEUTRAL_GREY;
  const members = (gid: string) => sources.filter((s) => state.assign[s.key] === gid);
  const years: number[] = [];
  for (let y = year(start); y <= year(end); y++) years.push(y);
  const yearPos = (y: number) => ((dayOf(y, 0) - start) / span) * 100;

  return (
    <Stack gap="sm">
      <Text size="sm">
        Google gives every phone (and every reinstall) its own device number. Devices that hand off to each other are
        grouped into one track; devices that recorded at the same time stay separate so their points don't zig-zag. Move
        a device to change it.
      </Text>

      {groups.map((g) => {
        const m = members(g.id);
        if (m.length === 0) return null;
        const pts = m.reduce((n, s) => n + s.points, 0);
        const from = Math.min(...m.map((s) => s.from ?? Infinity));
        const to = Math.max(...m.map((s) => s.to ?? 0));
        return (
          <Paper key={g.id} withBorder p="xs">
            <Group justify="space-between" wrap="nowrap">
              <Group gap="xs" wrap="nowrap">
                <Box w={12} h={12} style={{ borderRadius: 3, background: colorOf(g.id) }} />
                <div>
                  <Text size="sm" fw={700}>
                    {g.label}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {m.length} {m.length === 1 ? "device" : "devices"} · {formatCount(pts)} points ·{" "}
                    {new Date(from).getUTCFullYear()}–{new Date(to).getUTCFullYear()}
                  </Text>
                </div>
              </Group>
              <TargetPicker
                value={state.groupTargets[g.id]!}
                tracks={tracks}
                onChange={(t) => setState({ ...state, groupTargets: { ...state.groupTargets, [g.id]: t } })}
              />
            </Group>
          </Paper>
        );
      })}

      <Paper withBorder p="xs">
        <Group gap="xs" wrap="nowrap" mb={4}>
          <Box w={222} style={{ minWidth: 222 }} />
          <Box pos="relative" h={18} style={{ flex: 1 }}>
            {years
              .filter((y, i) => i === 0 || yearPos(y) - yearPos(years[i - 1]!) >= 4)
              .map((y) => (
                <Text key={y} size="xs" c="dimmed" pos="absolute" left={`${Math.max(0, yearPos(y))}%`} top={0}>
                  {String(y).slice(2)}
                </Text>
              ))}
          </Box>
          <Box w={86} style={{ minWidth: 86 }} />
        </Group>
        <Stack gap={3}>
          {sources.map((s) => {
            const assigned = state.assign[s.key] ?? OWN;
            const others = groupIndex.has(assigned) ? members(assigned).filter((o) => o.key !== s.key) : [];
            const overlap = others.length > 0 ? overlapDays(s, others) : 0;
            const tolerance = Math.max(2, Math.round(countDays(s.dayRuns) * 0.02));
            return (
              <Group key={s.key} gap="xs" wrap="nowrap" align="center">
                <Box w={222} style={{ minWidth: 222 }}>
                  <Group gap={4} wrap="nowrap">
                    <Select
                      size="xs"
                      w={120}
                      allowDeselect={false}
                      aria-label={`Group for ${s.label}`}
                      value={assigned}
                      onChange={(v) => v && setState({ ...state, assign: { ...state.assign, [s.key]: v } })}
                      data={[
                        ...groups.map((g) => ({ value: g.id, label: g.label })),
                        { value: OWN, label: "Own track" },
                        { value: SKIP, label: "Skip" },
                      ]}
                    />
                    <Tooltip label={`${s.label} · ${formatCount(s.points)} points`}>
                      <Text size="xs" truncate style={{ flex: 1 }}>
                        {s.label.replace(/^Google device /, "#")}
                      </Text>
                    </Tooltip>
                  </Group>
                </Box>
                <Box
                  pos="relative"
                  h={12}
                  style={{ flex: 1, background: "var(--mantine-color-default-hover)", borderRadius: 3 }}>
                  {barRuns(s.dayRuns, minGap).map(([a, b]) => (
                    <Box
                      key={a}
                      pos="absolute"
                      top={0}
                      h={12}
                      left={`${((a - start) / span) * 100}%`}
                      w={`max(2px, ${((b - a + 1) / span) * 100}%)`}
                      style={{ background: colorOf(assigned), borderRadius: 2 }}
                    />
                  ))}
                </Box>
                <Box w={86} style={{ minWidth: 86 }}>
                  {overlap > tolerance && (
                    <Tooltip label="Points from these devices on the same days will interleave on one track. Use the date filters below, or give this device its own track.">
                      <Badge size="xs" color="orange" variant="light">
                        overlaps {overlap} d
                      </Badge>
                    </Tooltip>
                  )}
                </Box>
              </Group>
            );
          })}
        </Stack>
      </Paper>
    </Stack>
  );
}
