// Timeline bar along the bottom of the map (docs/10-timeline-and-playback.md#range-selection-time-picker):
// an activity histogram (stacked per track) with a range brush. Drag across the bars to select a
// range, drag its edges to resize, drag it to move, click a bar for that bucket; wheel to zoom,
// drag the date axis (or shift-drag) to pan.
import { ActionIcon, Box, Button, Group, Text, Tooltip } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import type { DayCount } from "@outside/shared";
import { useEffect, useMemo, useRef, useState } from "react";

const DAY_MS = 86_400_000;
const BAR_H = 64;
const AXIS_H = 18;
const MIN_BAR_PX = 3;

/** "2024-03-01" ↔ day number (days since 1970-01-01, calendar dates without a timezone). */
export const dayNum = (key: string): number => {
  const [y, m, d] = key.split("-").map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / DAY_MS);
};
export const dayKeyOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

export interface DayRangeSel {
  from: number;
  to: number; // inclusive
}

interface Props {
  /** Days with data, with per-track counts. */
  days: DayCount[];
  colors: Record<string, string>;
  /** Day numbers spanning all the data (for "All" and the default view). */
  extent: DayRangeSel | null;
  selection: DayRangeSel;
  onSelect: (s: DayRangeSel) => void;
  onJump: (dir: "prev" | "next") => void;
  today: number;
  loading?: boolean;
}

const BUCKETS = [1, 7, 30, 91, 365];
const fmt = (n: number, opts: Intl.DateTimeFormatOptions) =>
  new Date(n * DAY_MS).toLocaleDateString(undefined, { timeZone: "UTC", ...opts });

export function selectionLabel(s: DayRangeSel): string {
  const full: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
  if (s.from === s.to) return fmt(s.from, { weekday: "short", ...full });
  const a = new Date(s.from * DAY_MS);
  const b = new Date(s.to * DAY_MS);
  const wholeMonth = a.getUTCDate() === 1 && new Date((s.to + 1) * DAY_MS).getUTCDate() === 1 && s.to - s.from < 31;
  if (wholeMonth) return fmt(s.from, { month: "long", year: "numeric" });
  const wholeYear = a.getUTCMonth() === 0 && a.getUTCDate() === 1 && b.getUTCMonth() === 11 && b.getUTCDate() === 31;
  if (wholeYear && a.getUTCFullYear() === b.getUTCFullYear()) return String(a.getUTCFullYear());
  return `${fmt(s.from, full)} – ${fmt(s.to, full)} · ${s.to - s.from + 1} days`;
}

/** What a selection is, so stepping keeps it: a calendar month steps a month, a year a year. */
export type RangeUnit = "day" | "week" | "month" | "year" | "range";

const utc = (n: number) => new Date(n * DAY_MS);
const dayOf = (y: number, m: number, d = 1) => Math.round(Date.UTC(y, m, d) / DAY_MS);

export function rangeUnit(s: DayRangeSel): RangeUnit {
  const len = s.to - s.from + 1;
  if (len === 1) return "day";
  if (len === 7) return "week";
  const a = utc(s.from);
  if (a.getUTCDate() === 1 && utc(s.to + 1).getUTCDate() === 1) {
    if (len <= 31) return "month";
    if (a.getUTCMonth() === 0 && utc(s.to + 1).getUTCMonth() === 0 && len <= 366) return "year";
  }
  return "range";
}

/** The selection of the same unit (and length, for plain ranges) that contains `day`. */
export function rangeAround(day: number, unit: RangeUnit, len: number, dir: "prev" | "next"): DayRangeSel {
  const d = utc(day);
  switch (unit) {
    case "day":
      return { from: day, to: day };
    case "month":
      return {
        from: dayOf(d.getUTCFullYear(), d.getUTCMonth()),
        to: dayOf(d.getUTCFullYear(), d.getUTCMonth() + 1) - 1,
      };
    case "year":
      return { from: dayOf(d.getUTCFullYear(), 0), to: dayOf(d.getUTCFullYear() + 1, 0) - 1 };
    default:
      // Weeks and plain ranges: end on the day going back, start on it going forward.
      return dir === "prev" ? { from: day - len + 1, to: day } : { from: day, to: day + len - 1 };
  }
}

/** The previous or next selection of the same unit. */
export function stepRange(s: DayRangeSel, dir: "prev" | "next"): DayRangeSel {
  const unit = rangeUnit(s);
  const sign = dir === "prev" ? -1 : 1;
  const a = utc(s.from);
  if (unit === "month") return rangeAround(dayOf(a.getUTCFullYear(), a.getUTCMonth() + sign), unit, 0, dir);
  if (unit === "year") return rangeAround(dayOf(a.getUTCFullYear() + sign, 0), unit, 0, dir);
  const len = s.to - s.from + 1;
  return { from: s.from + sign * len, to: s.to + sign * len };
}

const UNIT_NAME: Record<RangeUnit, string> = { day: "day", week: "week", month: "month", year: "year", range: "range" };

/** Presets anchored on the selection's end. */
function preset(
  kind: "day" | "week" | "month" | "year" | "all",
  sel: DayRangeSel,
  extent: DayRangeSel | null,
): DayRangeSel {
  const end = sel.to;
  const d = new Date(end * DAY_MS);
  switch (kind) {
    case "day":
      return { from: end, to: end };
    case "week":
      return { from: end - 6, to: end };
    case "month": {
      const from = Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / DAY_MS);
      const to = Math.round(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / DAY_MS) - 1;
      return { from, to };
    }
    case "year": {
      const from = Math.round(Date.UTC(d.getUTCFullYear(), 0, 1) / DAY_MS);
      return { from, to: Math.round(Date.UTC(d.getUTCFullYear() + 1, 0, 1) / DAY_MS) - 1 };
    }
    case "all":
      return extent ?? sel;
  }
}

type Drag =
  | { kind: "brush"; start: number; moved: boolean }
  | { kind: "edge"; edge: "from" | "to" }
  | { kind: "move"; grab: number; orig: DayRangeSel }
  | { kind: "pan"; x: number; view: DayRangeSel };

export function Timeline({ days, colors, extent, selection, onSelect, onJump, today, loading }: Props) {
  const { ref, width } = useElementSize();
  const [view, setView] = useState<DayRangeSel | null>(null);
  const [draft, setDraft] = useState<DayRangeSel | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const drag = useRef<Drag | null>(null);
  const unitName = UNIT_NAME[rangeUnit(selection)];
  const svgRef = useRef<SVGSVGElement>(null);

  // Default view: everything (padded); keep the selection in view when it moves elsewhere.
  const full = useMemo<DayRangeSel>(() => {
    const e = extent ?? { from: selection.from - 30, to: selection.to + 1 };
    const pad = Math.max(2, Math.round((e.to - e.from) * 0.02));
    return { from: Math.min(e.from, selection.from) - pad, to: Math.max(e.to, selection.to) + pad };
  }, [extent, selection.from, selection.to]);
  const v = view ?? full;
  useEffect(() => {
    if (view && (selection.to < view.from || selection.from > view.to)) {
      const span = view.to - view.from;
      const mid = Math.round((selection.from + selection.to) / 2);
      setView({ from: mid - Math.round(span / 2), to: mid + Math.round(span / 2) });
    }
  }, [selection.from, selection.to, view]);

  const span = Math.max(1, v.to - v.from + 1);
  const x = (day: number) => ((day - v.from) / span) * width;
  const dayAt = (px: number) => Math.floor(v.from + (px / Math.max(1, width)) * span);
  const bucket = BUCKETS.find((b) => (span / b) * MIN_BAR_PX <= width) ?? 365;

  // Stack per bucket and track.
  const { bars, max } = useMemo(() => {
    const m = new Map<number, Record<string, number>>();
    for (const d of days) {
      const n = dayNum(d.day);
      if (n < v.from - bucket || n > v.to + bucket) continue;
      const b = Math.floor(n / bucket) * bucket;
      const rec = m.get(b) ?? {};
      for (const [t, c] of Object.entries(d.byTrack ?? { all: d.count })) rec[t] = (rec[t] ?? 0) + c;
      m.set(b, rec);
    }
    let mx = 1;
    for (const rec of m.values())
      mx = Math.max(
        mx,
        Object.values(rec).reduce((a, c) => a + c, 0),
      );
    return { bars: [...m.entries()], max: mx };
  }, [days, v.from, v.to, bucket]);
  const h = (c: number) => (Math.sqrt(c) / Math.sqrt(max)) * (BAR_H - 4);

  // Axis ticks: years, or months when zoomed in, or days.
  const ticks = useMemo(() => {
    const out: { day: number; label: string; major: boolean }[] = [];
    const startY = new Date(v.from * DAY_MS).getUTCFullYear();
    const endY = new Date(v.to * DAY_MS).getUTCFullYear();
    if (span > 900) {
      const every = span > 4000 ? 2 : 1;
      for (let y = startY; y <= endY + 1; y += every)
        out.push({ day: Math.round(Date.UTC(y, 0, 1) / DAY_MS), label: String(y), major: true });
    } else if (span > 45) {
      const every = span > 400 ? 3 : 1;
      for (let y = startY; y <= endY; y++)
        for (let mo = 0; mo < 12; mo += every) {
          const day = Math.round(Date.UTC(y, mo, 1) / DAY_MS);
          out.push({ day, label: mo === 0 ? String(y) : fmt(day, { month: "short" }), major: mo === 0 });
        }
    } else {
      const every = span > 20 ? 7 : span > 10 ? 2 : 1;
      for (let d = v.from; d <= v.to; d += every)
        out.push({
          day: d,
          label: fmt(d, { day: "numeric", month: "short" }),
          major: new Date(d * DAY_MS).getUTCDate() === 1,
        });
    }
    return out.filter((t) => t.day >= v.from && t.day <= v.to);
  }, [v.from, v.to, span]);

  const sel = draft ?? selection;
  const pxOf = (e: React.PointerEvent | React.WheelEvent) =>
    e.clientX - (svgRef.current?.getBoundingClientRect().left ?? 0);

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    const px = pxOf(e);
    const y = e.clientY - (svgRef.current?.getBoundingClientRect().top ?? 0);
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const sx0 = x(sel.from);
    const sx1 = x(sel.to + 1);
    if (y > BAR_H || e.shiftKey || e.button === 1) drag.current = { kind: "pan", x: px, view: v };
    else if (Math.abs(px - sx0) <= 6) drag.current = { kind: "edge", edge: "from" };
    else if (Math.abs(px - sx1) <= 6) drag.current = { kind: "edge", edge: "to" };
    else if (px > sx0 && px < sx1 && sel.to > sel.from) drag.current = { kind: "move", grab: dayAt(px), orig: sel };
    else drag.current = { kind: "brush", start: dayAt(px), moved: false };
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const px = pxOf(e);
    const day = dayAt(px);
    setHover(day);
    const d = drag.current;
    if (!d) return;
    const clampDay = (n: number) => Math.min(n, today);
    if (d.kind === "pan") {
      const shift = Math.round(((d.x - px) / Math.max(1, width)) * (d.view.to - d.view.from + 1));
      setView({ from: d.view.from + shift, to: d.view.to + shift });
    } else if (d.kind === "brush") {
      if (day !== d.start) d.moved = true;
      setDraft({ from: Math.min(d.start, day), to: clampDay(Math.max(d.start, day)) });
    } else if (d.kind === "edge") {
      const s = draft ?? selection;
      const next =
        d.edge === "from"
          ? { from: Math.min(day, s.to), to: s.to }
          : { from: s.from, to: clampDay(Math.max(day - 1, s.from)) };
      setDraft(next);
    } else if (d.kind === "move") {
      const shift = day - d.grab;
      const len = d.orig.to - d.orig.from;
      const to = clampDay(d.orig.to + shift);
      setDraft({ from: to - len, to });
    }
  }

  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "brush" && !d.moved) {
      // A click selects the bucket under the cursor (a day when zoomed in, else a week, month…).
      const day = dayAt(pxOf(e));
      const b = Math.floor(day / bucket) * bucket;
      onSelect({ from: b, to: Math.min(b + bucket - 1, today) });
    } else if (draft) onSelect(draft);
    setDraft(null);
  }

  function onWheel(e: React.WheelEvent<SVGSVGElement>) {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const shift = Math.round((e.deltaX / Math.max(1, width)) * span);
      setView({ from: v.from + shift, to: v.to + shift });
      return;
    }
    const at = dayAt(pxOf(e));
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    const nextSpan = Math.min(Math.max(7, span * factor), 365 * 60);
    const ratio = (at - v.from) / span;
    const from = Math.round(at - ratio * nextSpan);
    setView({ from, to: Math.round(from + nextSpan) });
  }

  const hoverDay = hover !== null && hover >= v.from && hover <= v.to ? hover : null;
  const hoverCount = hoverDay !== null ? (days.find((d) => d.day === dayKeyOf(hoverDay))?.count ?? 0) : 0;

  return (
    // Docked along the bottom of the page, full width (the map page places it under the map and panels).
    <Box
      p="xs"
      style={{
        flexShrink: 0,
        borderTop: "1px solid var(--mantine-color-default-border)",
        background: "var(--mantine-color-body)",
      }}>
      <Group justify="space-between" gap="xs" mb={4} wrap="nowrap">
        <Group gap={4} wrap="nowrap">
          {(["day", "week", "month", "year", "all"] as const).map((k) => (
            <Button key={k} size="compact-xs" variant="subtle" onClick={() => onSelect(preset(k, selection, extent))}>
              {k === "all" ? "All" : k[0]!.toUpperCase() + k.slice(1)}
            </Button>
          ))}
        </Group>
        <Group gap={4} wrap="nowrap">
          <Tooltip label={`Previous ${unitName} with data`}>
            <ActionIcon
              variant="default"
              size="sm"
              onClick={() => onJump("prev")}
              aria-label={`Previous ${unitName} with data`}>
              «
            </ActionIcon>
          </Tooltip>
          <Tooltip label={`Previous ${unitName}`}>
            <ActionIcon
              variant="default"
              size="sm"
              aria-label={`Previous ${unitName}`}
              onClick={() => onSelect(stepRange(selection, "prev"))}>
              ‹
            </ActionIcon>
          </Tooltip>
          <Text size="sm" fw={700} miw={190} ta="center">
            {selectionLabel(sel)}
          </Text>
          <Tooltip label={`Next ${unitName}`}>
            <ActionIcon
              variant="default"
              size="sm"
              aria-label={`Next ${unitName}`}
              disabled={selection.to >= today}
              onClick={() => {
                // Weeks and plain ranges stop at today; months and years may run past it.
                const n = stepRange(selection, "next");
                const unit = rangeUnit(selection);
                const clamp = (unit === "week" || unit === "range") && n.to > today;
                onSelect(clamp ? { from: today - (n.to - n.from), to: today } : n);
              }}>
              ›
            </ActionIcon>
          </Tooltip>
          <Tooltip label={`Next ${unitName} with data`}>
            <ActionIcon
              variant="default"
              size="sm"
              disabled={selection.to >= today}
              onClick={() => onJump("next")}
              aria-label={`Next ${unitName} with data`}>
              »
            </ActionIcon>
          </Tooltip>
        </Group>
        <Text size="xs" c="dimmed" miw={150} ta="right">
          {loading
            ? "Loading…"
            : hoverDay !== null
              ? `${fmt(hoverDay, { day: "numeric", month: "short", year: "numeric" })} · ${hoverCount.toLocaleString()} pts`
              : `${bucket === 1 ? "per day" : bucket === 7 ? "per week" : bucket === 30 ? "per ~month" : bucket === 91 ? "per quarter" : "per year"} · scroll to zoom`}
        </Text>
      </Group>
      <Box ref={ref} style={{ userSelect: "none", touchAction: "none" }}>
        <svg
          ref={svgRef}
          width={width}
          height={BAR_H + AXIS_H}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => setHover(null)}
          onWheel={onWheel}
          onDoubleClick={() => setView(null)}
          style={{ display: "block", cursor: drag.current?.kind === "pan" ? "grabbing" : "crosshair" }}>
          <rect x={0} y={0} width={width} height={BAR_H} fill="var(--mantine-color-default-hover)" rx={4} />
          {bars.map(([b, rec]) => {
            const bx = x(b);
            const bw = Math.max(1, x(b + bucket) - bx - (bucket > 1 ? 1 : 0.5));
            const total = Object.values(rec).reduce((sum, n) => sum + n, 0);
            const height = h(total); // sqrt scale so quiet days still show; each track gets its share
            let y = BAR_H;
            return Object.entries(rec).map(([t, c]) => {
              const bh = (height * c) / total;
              y -= bh;
              return (
                <rect
                  key={`${b}-${t}`}
                  x={bx}
                  y={y}
                  width={bw}
                  height={bh}
                  fill={colors[t] ?? "#868e96"}
                  opacity={0.85}
                />
              );
            });
          })}
          {/* selection */}
          <rect
            x={x(sel.from)}
            y={0}
            width={Math.max(2, x(sel.to + 1) - x(sel.from))}
            height={BAR_H}
            fill="var(--mantine-color-orange-5)"
            fillOpacity={0.18}
            stroke="var(--mantine-color-orange-6)"
            strokeWidth={1.5}
            rx={3}
          />
          {[sel.from, sel.to + 1].map((d) => (
            <rect
              key={d}
              x={x(d) - 2}
              y={BAR_H / 2 - 10}
              width={4}
              height={20}
              rx={2}
              fill="var(--mantine-color-orange-6)"
              style={{ cursor: "ew-resize" }}
            />
          ))}
          {hoverDay !== null && (
            <line
              x1={x(hoverDay + 0.5)}
              x2={x(hoverDay + 0.5)}
              y1={0}
              y2={BAR_H}
              stroke="currentColor"
              strokeOpacity={0.3}
            />
          )}
          {/* axis */}
          {ticks.map((t) => (
            <g key={t.day}>
              <line
                x1={x(t.day)}
                x2={x(t.day)}
                y1={BAR_H}
                y2={BAR_H + (t.major ? 6 : 3)}
                stroke="currentColor"
                strokeOpacity={0.5}
              />
              <text x={x(t.day) + 3} y={BAR_H + 14} fontSize={10} fill="currentColor" opacity={t.major ? 0.85 : 0.55}>
                {t.label}
              </text>
            </g>
          ))}
        </svg>
      </Box>
    </Box>
  );
}
