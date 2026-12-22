// The timeline's calendar (its "Calendar" button opens it): a month as a heatmap, each day coloured by
// its distance or points (quartiles of the year's days with data; @outside/shared calendar), like the
// phone's day sheet. Click a day to select it. Data: the timeline's own GET /days.
import { ActionIcon, Box, Button, Group, Popover, SegmentedControl, Text, UnstyledButton } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import {
  addMonths,
  type DayCount,
  HEAT_OPACITY,
  type HeatMetric,
  heatLevel,
  heatThresholds,
  monthWeeks,
} from "@outside/shared";
import { useMemo, useState } from "react";
import { type DayRangeSel, dayKeyOf, dayNum, formatDayNum } from "../lib/days";
import { formatCount, formatDistance } from "../lib/format";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const CELL = 34;

interface Props {
  days: DayCount[];
  selection: DayRangeSel;
  today: number;
  onPick: (day: number) => void;
}

export function CalendarButton({ days, selection, today, onPick }: Props) {
  const [opened, setOpened] = useState(false);
  return (
    <Popover opened={opened} onChange={setOpened} position="top-start" withArrow shadow="md">
      <Popover.Target>
        <Button size="compact-xs" variant={opened ? "light" : "subtle"} onClick={() => setOpened((o) => !o)}>
          Calendar
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        {/* Mounted while open, so it opens on the selection's month each time. */}
        {opened && (
          <MonthHeatmap
            days={days}
            selection={selection}
            today={today}
            onPick={(d) => {
              onPick(d);
              setOpened(false);
            }}
          />
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

function MonthHeatmap({ days, selection, today, onPick }: Props) {
  const [month, setMonth] = useState(dayKeyOf(selection.to).slice(0, 7));
  const [metric, setMetric] = useLocalStorage<HeatMetric>({ key: "outside.calendar.metric", defaultValue: "distance" });
  const year = month.slice(0, 4);
  const yearDays = useMemo(() => days.filter((d) => d.day.startsWith(year)), [days, year]);
  const byDay = useMemo(() => new Map(yearDays.map((d) => [d.day, d])), [yearDays]);
  const thresholds = useMemo(() => heatThresholds(yearDays, metric), [yearDays, metric]);
  const inMonth = yearDays.filter((d) => d.day.startsWith(month));
  const total = inMonth.reduce((a, d) => a + (metric === "points" ? d.count : (d.distanceM ?? 0)), 0);
  const todayMonth = dayKeyOf(today).slice(0, 7);

  return (
    <Box w={7 * CELL + 12}>
      <Group justify="space-between" wrap="nowrap" mb={6}>
        <ActionIcon
          variant="default"
          size="sm"
          aria-label="Previous month"
          onClick={() => setMonth(addMonths(month, -1))}>
          ‹
        </ActionIcon>
        <Box ta="center">
          <Text size="sm" fw={700}>
            {formatDayNum(dayNum(`${month}-01`), { month: "long", year: "numeric" })}
          </Text>
          <Text size="xs" c="dimmed">
            {metric === "points" ? `${formatCount(total)} points` : formatDistance(total)} · {inMonth.length} days
          </Text>
        </Box>
        <ActionIcon
          variant="default"
          size="sm"
          aria-label="Next month"
          disabled={month >= todayMonth}
          onClick={() => setMonth(addMonths(month, 1))}>
          ›
        </ActionIcon>
      </Group>
      <Box style={{ display: "grid", gridTemplateColumns: `repeat(7, ${CELL}px)`, gap: 2, justifyContent: "center" }}>
        {WEEKDAYS.map((w) => (
          <Text key={w} size="xs" c="dimmed" ta="center">
            {w[0]}
          </Text>
        ))}
        {monthWeeks(month)
          .flat()
          .map((key, i) => {
            if (!key) return <Box key={i} h={CELL} />;
            const n = dayNum(key);
            const level = heatLevel(byDay.get(key), metric, thresholds);
            const selected = n >= selection.from && n <= selection.to;
            const d = byDay.get(key);
            return (
              <UnstyledButton
                key={key}
                disabled={n > today}
                onClick={() => onPick(n)}
                title={
                  d
                    ? `${key} · ${formatCount(d.count)} points${d.distanceM !== undefined ? ` · ${formatDistance(d.distanceM)}` : ""}`
                    : key
                }
                style={{
                  position: "relative",
                  height: CELL,
                  borderRadius: 6,
                  display: "grid",
                  placeItems: "center",
                  opacity: n > today ? 0.35 : 1,
                  outline: selected ? "2px solid var(--mantine-color-text)" : undefined,
                  outlineOffset: -2,
                }}>
                <Box
                  style={{
                    position: "absolute",
                    inset: 0,
                    borderRadius: 6,
                    background: level ? "var(--mantine-primary-color-filled)" : "var(--mantine-color-default-hover)",
                    opacity: level ? HEAT_OPACITY[level] : 1,
                  }}
                />
                <Text
                  size="xs"
                  fw={n === today ? 700 : 400}
                  style={{ position: "relative", color: level >= 3 ? "var(--mantine-color-white)" : undefined }}>
                  {Number(key.slice(8))}
                </Text>
              </UnstyledButton>
            );
          })}
      </Box>
      <SegmentedControl
        mt="xs"
        size="xs"
        fullWidth
        value={metric}
        onChange={(v) => setMetric(v as HeatMetric)}
        data={[
          { value: "distance", label: "Distance" },
          { value: "points", label: "Points" },
        ]}
      />
    </Box>
  );
}
