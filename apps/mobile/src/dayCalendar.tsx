// The day sheet's open part (src/daySheet.tsx): a month as a calendar heatmap, each day coloured by its
// distance or points (quartiles of the year's days with data; @outside/shared calendar), and the year's
// histogram by week below it, stacked per track for points like the web's timeline. Tap a day to show
// it on the map; tap the histogram to show that week's month. Data: GET /days for the calendar year.
import {
  addDays,
  addMonths,
  type DayCount,
  dayRange,
  HEAT_OPACITY,
  type HeatMetric,
  heatLevel,
  heatThresholds,
  monthWeeks,
} from "@outside/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { IconButton, SegmentedButtons, Text, useTheme } from "react-native-paper";
import { getMeta, setMeta } from "./db";
import { formatCount } from "./format";
import { yearWeeks } from "./lib/yearWeeks";
import { usePaired } from "./session";

const HEADER_H = 44;
const WEEKDAYS_H = 18;
const CELL_H = 38;
const TOGGLE_H = 36;
const BARS_H = 44;
const MONTHS_H = 14;
const GAP = 8;
/** The open part's height: fixed (six week rows every month), so the sheet knows how far to open. */
export const CALENDAR_H = HEADER_H + WEEKDAYS_H + 6 * CELL_H + GAP + TOGGLE_H + GAP + BARS_H + MONTHS_H + GAP;

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const MONTH_LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const METRIC_KEY = "calendar_metric";

const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

const formatKm = (m: number) => `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;

interface Props {
  /** The day the map shows. */
  day: string;
  today: string;
  tz: string;
  trackIds: string[];
  trackColors: Map<string, string>;
  onPick: (day: string) => void;
}

export function DayCalendar({ day, today, tz, trackIds, trackColors, onPick }: Props) {
  const { api } = usePaired();
  const theme = useTheme();
  const accent = theme.colors.primary;
  const [month, setMonth] = useState(day.slice(0, 7));
  useEffect(() => setMonth(day.slice(0, 7)), [day]);
  const [metric, setMetricState] = useState<HeatMetric>(() =>
    getMeta(METRIC_KEY) === "points" ? "points" : "distance",
  );
  const setMetric = (m: HeatMetric) => {
    setMetricState(m);
    setMeta(METRIC_KEY, m);
  };

  const year = Number(month.slice(0, 4));
  const days = useQuery({
    queryKey: ["days", trackIds, "year", year],
    queryFn: () =>
      api.days({
        tracks: trackIds,
        from: dayRange(`${year}-01-01`, tz).from,
        to: dayRange(`${year}-12-31`, tz).to,
        byTrack: true,
        limit: 400,
      }),
    enabled: trackIds.length > 0,
  });
  const items = useMemo(() => days.data?.items ?? [], [days.data]);
  const byDay = useMemo(() => new Map<string, DayCount>(items.map((d) => [d.day, d])), [items]);
  const thresholds = useMemo(() => heatThresholds(items, metric), [items, metric]);
  const weeks = useMemo(() => yearWeeks(year, items, metric), [year, items, metric]);
  const maxWeek = Math.max(1, ...weeks.map((w) => w.total));

  // The month's summary: total and days with data.
  const inMonth = items.filter((d) => d.day.startsWith(month));
  const total = inMonth.reduce((a, d) => a + (metric === "points" ? d.count : (d.distanceM ?? 0)), 0);
  const summary = days.isLoading
    ? "Loading…"
    : `${metric === "points" ? `${formatCount(total)} points` : formatKm(total)} · ${inMonth.length} days`;

  const [barsWidth, setBarsWidth] = useState(1);

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <IconButton icon="chevron-left" size={20} onPress={() => setMonth((m) => addMonths(m, -1))} />
        <View style={styles.title}>
          <Text variant="titleSmall">{monthLabel(month)}</Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {summary}
          </Text>
        </View>
        <IconButton
          icon="chevron-right"
          size={20}
          disabled={month >= today.slice(0, 7)}
          onPress={() => setMonth((m) => addMonths(m, 1))}
        />
      </View>

      <View style={styles.weekdays}>
        {WEEKDAYS.map((w, i) => (
          <Text key={i} variant="labelSmall" style={[styles.weekday, { color: theme.colors.onSurfaceVariant }]}>
            {w}
          </Text>
        ))}
      </View>
      {monthWeeks(month).map((week, r) => (
        <View key={r} style={styles.week}>
          {week.map((key, c) => {
            if (!key) return <View key={c} style={styles.cell} />;
            const level = heatLevel(byDay.get(key), metric, thresholds);
            const future = key > today;
            return (
              <Pressable
                key={c}
                style={styles.cell}
                disabled={future}
                onPress={() => onPick(key)}
                accessibilityLabel={key}>
                <View
                  style={[
                    styles.fill,
                    level
                      ? { backgroundColor: accent, opacity: HEAT_OPACITY[level] }
                      : { backgroundColor: theme.colors.surfaceVariant, opacity: 0.5 },
                  ]}
                />
                {key === day && <View style={[styles.fill, styles.outline, { borderColor: theme.colors.onSurface }]} />}
                <Text
                  variant="labelMedium"
                  style={{
                    color: level >= 3 ? theme.colors.onPrimary : theme.colors.onSurface,
                    opacity: future ? 0.35 : 1,
                    fontWeight: key === today ? "700" : "400",
                  }}>
                  {Number(key.slice(8))}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}

      <View style={styles.toggle}>
        <SegmentedButtons
          density="small"
          value={metric}
          onValueChange={(v) => setMetric(v as HeatMetric)}
          buttons={[
            { value: "distance", label: "Distance" },
            { value: "points", label: "Points" },
          ]}
        />
      </View>

      {/* One touch target for the whole strip: the bars don't take touches, so locationX is the strip's. */}
      <Pressable
        style={styles.bars}
        onLayout={(e) => setBarsWidth(e.nativeEvent.layout.width)}
        onPress={(e) => {
          const w = weeks[Math.floor((e.nativeEvent.locationX / barsWidth) * weeks.length)];
          // A week belongs to the month of its Thursday; the first may start in December.
          if (w) setMonth(addDays(w.start, 3).slice(0, 7));
        }}>
        {weeks.map((w) => {
          const h = Math.sqrt(w.total / maxWeek) * BARS_H; // sqrt so quiet weeks still show, as on the web
          // Weeks that touch the shown month stand out.
          const shown = w.start.slice(0, 7) <= month && addDays(w.start, 6).slice(0, 7) >= month;
          return (
            <View key={w.start} pointerEvents="none" style={[styles.bar, { opacity: shown ? 1 : 0.45 }]}>
              {w.parts.map(([t, v]) => (
                <View
                  key={t}
                  style={{ height: (h * v) / (w.total || 1), backgroundColor: trackColors.get(t) ?? accent }}
                />
              ))}
            </View>
          );
        })}
      </Pressable>
      <View style={styles.months}>
        {MONTH_LETTERS.map((m, i) => (
          <Text
            key={i}
            variant="labelSmall"
            style={[
              styles.monthLetter,
              { color: theme.colors.onSurfaceVariant },
              `${year}-${String(i + 1).padStart(2, "0")}` === month && {
                color: theme.colors.primary,
                fontWeight: "700",
              },
            ]}>
            {m}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { height: CALENDAR_H, paddingHorizontal: 8 },
  header: { height: HEADER_H, flexDirection: "row", alignItems: "center" },
  title: { flex: 1, alignItems: "center" },
  weekdays: { height: WEEKDAYS_H, flexDirection: "row" },
  weekday: { flex: 1, textAlign: "center" },
  week: { height: CELL_H, flexDirection: "row" },
  cell: { flex: 1, alignItems: "center", justifyContent: "center" },
  fill: { position: "absolute", top: 2, bottom: 2, left: 2, right: 2, borderRadius: 8 },
  outline: { borderWidth: 2 },
  toggle: { marginTop: GAP, height: TOGGLE_H, justifyContent: "center" },
  bars: { marginTop: GAP, height: BARS_H, flexDirection: "row", alignItems: "flex-end", gap: 1 },
  bar: { flex: 1, flexDirection: "column-reverse" },
  months: { height: MONTHS_H, flexDirection: "row" },
  monthLetter: { flex: 1, textAlign: "center", fontSize: 10, lineHeight: MONTHS_H },
});
