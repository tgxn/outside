// Speed, accuracy and altitude over time (uPlot), with flagged points marked. The charts share one
// cursor; hovering reports the point under it, and dragging selects a time range for an override.
import { Stack, Text } from "@mantine/core";
import { distM, DROP_FLAGS, type FlagId } from "@outside/pipeline";
import type { RawPointOut } from "@outside/shared";
import { useEffect, useMemo, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { KIND_INFO, type PointKind } from "./flags";

interface Props {
  points: RawPointOut[];
  kinds: Map<number, PointKind>;
  tz: string;
  /** ts of the point to show the cursor at (from a map click). */
  focusTs: number | null;
  onHover: (ts: number | null) => void;
  onSelect: (range: [number, number] | null) => void;
}

const SYNC_KEY = "outside-processing";

export function ProcessingCharts({ points, kinds, tz, focusTs, onHover, onSelect }: Props) {
  const data = useMemo(() => {
    const x = points.map((p) => p.ts / 1000);
    const implied = points.map((p, i) => {
      const prev = points[i - 1];
      if (!prev) return null;
      const dt = (p.ts - prev.ts) / 1000;
      return dt > 0 ? distM(prev.lat, prev.lon, p.lat, p.lon) / dt : null;
    });
    const flagged = (vals: (number | null)[]) =>
      vals.map((v, i) => (DROP_FLAGS.has(kinds.get(points[i]!.ts) as FlagId) ? v : null));
    const reported = points.map((p) => p.spd);
    const acc = points.map((p) => p.acc);
    const alt = points.map((p) => p.alt);
    return {
      speed: [x, implied, reported, flagged(implied)] as uPlot.AlignedData,
      acc: [x, acc, flagged(acc)] as uPlot.AlignedData,
      alt: [x, alt, flagged(alt)] as uPlot.AlignedData,
    };
  }, [points, kinds]);

  return (
    <Stack gap={2}>
      <Chart
        title="Speed (m/s): implied between fixes, and as reported"
        data={data.speed}
        series={[
          { label: "implied", stroke: "#1c7ed6" },
          { label: "reported", stroke: "#94d82d" },
        ]}
        tz={tz}
        points={points}
        focusTs={focusTs}
        onHover={onHover}
        onSelect={onSelect}
      />
      <Chart
        title="Accuracy (m)"
        data={data.acc}
        series={[{ label: "accuracy", stroke: "#f08c00" }]}
        tz={tz}
        points={points}
        focusTs={focusTs}
        onHover={onHover}
        onSelect={onSelect}
      />
      <Chart
        title="Altitude (m)"
        data={data.alt}
        series={[{ label: "altitude", stroke: "#0c8599" }]}
        tz={tz}
        points={points}
        focusTs={focusTs}
        onHover={onHover}
        onSelect={onSelect}
      />
    </Stack>
  );
}

interface ChartProps {
  title: string;
  data: uPlot.AlignedData;
  series: { label: string; stroke: string }[];
  tz: string;
  points: RawPointOut[];
  focusTs: number | null;
  onHover: (ts: number | null) => void;
  onSelect: (range: [number, number] | null) => void;
}

function Chart({ title, data, series, tz, points, focusTs, onHover, onSelect }: ChartProps) {
  const el = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  // Latest callbacks/points without re-creating the chart.
  const cb = useRef({ onHover, onSelect, points });
  cb.current = { onHover, onSelect, points };

  useEffect(() => {
    if (!el.current) return;
    const opts: uPlot.Options = {
      width: el.current.clientWidth || 600,
      height: 110,
      tzDate: (ts) => uPlot.tzDate(new Date(ts * 1000), tz),
      legend: { show: false },
      cursor: {
        sync: { key: SYNC_KEY, setSeries: false },
        drag: { x: true, y: false, setScale: false },
        points: { size: 6 },
      },
      scales: { x: { time: true } },
      axes: [{ size: 30 }, { size: 46 }],
      series: [
        {},
        ...series.map((s) => ({ label: s.label, stroke: s.stroke, width: 1, spanGaps: false })),
        {
          label: "flagged",
          stroke: KIND_INFO.spike.color,
          width: 0,
          paths: () => null,
          points: { show: true, size: 6, fill: KIND_INFO.spike.color, stroke: KIND_INFO.spike.color },
        },
      ],
      hooks: {
        setCursor: [
          (u) => {
            const i = u.cursor.idx;
            cb.current.onHover(i == null ? null : (cb.current.points[i]?.ts ?? null));
          },
        ],
        setSelect: [
          (u) => {
            if (u.select.width < 4) {
              cb.current.onSelect(null);
              return;
            }
            const a = u.posToVal(u.select.left, "x");
            const b = u.posToVal(u.select.left + u.select.width, "x");
            cb.current.onSelect([Math.round(a * 1000), Math.round(b * 1000)]);
          },
        ],
      },
    };
    const u = new uPlot(opts, data, el.current);
    plot.current = u;
    const ro = new ResizeObserver(() => {
      if (el.current) u.setSize({ width: el.current.clientWidth, height: 110 });
    });
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      u.destroy();
      plot.current = null;
    };
    // The chart is rebuilt only when its shape changes; data updates go through setData below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tz, series.length]);

  useEffect(() => {
    plot.current?.setData(data);
  }, [data]);

  useEffect(() => {
    const u = plot.current;
    if (!u || focusTs === null) return;
    const left = u.valToPos(focusTs / 1000, "x");
    if (Number.isFinite(left)) u.setCursor({ left, top: 20 });
  }, [focusTs]);

  return (
    <div>
      <Text size="xs" c="dimmed">
        {title}
      </Text>
      <div ref={el} style={{ width: "100%" }} />
    </div>
  );
}
