// The day sheet's title for what the map shows (src/daySheet.tsx): short enough for a phone, with the
// length of a plain range on a second line.
import { type DayRangeSel, formatDayNum, rangeUnit } from "@outside/shared";

/** "Today", "Yesterday", "Tue, 3 Mar 2024", "March 2024", "2024", or "3 Mar – 9 Mar 2024" over "7 days". */
export function rangeTitle(s: DayRangeSel, today: number): { title: string; sub?: string } {
  const unit = rangeUnit(s);
  if (unit === "day") {
    if (s.from === today) return { title: "Today" };
    if (s.from === today - 1) return { title: "Yesterday" };
    return { title: formatDayNum(s.from, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) };
  }
  if (unit === "month") return { title: formatDayNum(s.from, { month: "long", year: "numeric" }) };
  if (unit === "year") return { title: formatDayNum(s.from, { year: "numeric" }) };
  const sameYear = formatDayNum(s.from, { year: "numeric" }) === formatDayNum(s.to, { year: "numeric" });
  const from = formatDayNum(s.from, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
  const to = formatDayNum(s.to, { day: "numeric", month: "short", year: "numeric" });
  return { title: `${from} – ${to}`, sub: `${s.to - s.from + 1} days` };
}
