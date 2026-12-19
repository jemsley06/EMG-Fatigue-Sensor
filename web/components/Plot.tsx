"use client";
import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

export type Series = { label: string; color: string; width?: number; dash?: number[]; scale?: string };

type Props = {
  data: uPlot.AlignedData;
  series: Series[];
  height: number;
  xLabel?: string;
  yLabel?: string;
  y2Label?: string;
  yRange?: [number, number] | null;
  xRange?: [number, number] | null;
  bands?: [number, number][]; // shaded x-intervals, e.g. detected reps
  live?: boolean; // skip legend values / cursor work on high-rate updates
};

// Scale range that tolerates empty data (null bounds) and flat signals.
function safeRange(lo: number | null, hi: number | null, pad: number): uPlot.Range.MinMax {
  if (lo == null || hi == null || !Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (lo === hi) return [lo - 1, hi + 1];
  if (pad === 0) return [lo, hi];
  return uPlot.rangeNum(lo, hi, pad, true) as uPlot.Range.MinMax;
}

const AXIS = { stroke: "#6e6e73", grid: { stroke: "#ececef", width: 1 }, ticks: { stroke: "#d2d2d7", width: 1 } };
const FONT = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

export function Plot({ data, series, height, xLabel, yLabel, y2Label, yRange, xRange, bands, live }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const bandsRef = useRef(bands);
  bandsRef.current = bands;
  const yRangeRef = useRef(yRange);
  yRangeRef.current = yRange;
  const xRangeRef = useRef(xRange);
  xRangeRef.current = xRange;
  const key = JSON.stringify([series, xLabel, yLabel, y2Label, height, live, !!yRange]);

  useEffect(() => {
    if (!host.current) return;
    const hasY2 = series.some((s) => s.scale === "y2");
    const opts: uPlot.Options = {
      width: host.current.clientWidth,
      height,
      pxAlign: 0,
      legend: { show: !live },
      cursor: live ? { show: false } : { drag: { x: true, y: false }, points: { size: 5 } },
      scales: {
        x: { time: false, range: (_u, lo, hi) => xRangeRef.current ?? safeRange(lo, hi, 0) },
        y: { range: (_u, lo, hi) => yRangeRef.current ?? safeRange(lo, hi, 0.1) },
        ...(hasY2 ? { y2: { range: (_u, lo, hi) => safeRange(lo, hi, 0.1) } } : {}),
      },
      axes: [
        { ...AXIS, font: FONT, labelFont: FONT, label: xLabel, labelSize: 16, size: 36 },
        { ...AXIS, font: FONT, labelFont: FONT, label: yLabel, labelSize: 16, size: 56 },
        ...(hasY2
          ? [{ ...AXIS, font: FONT, labelFont: FONT, label: y2Label, labelSize: 16, size: 56, side: 1, scale: "y2", grid: { show: false } }]
          : []),
      ],
      series: [
        { label: xLabel ?? "x" },
        ...series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: s.width ?? 1,
          dash: s.dash,
          scale: s.scale ?? "y",
          points: { show: false },
          spanGaps: false,
        })),
      ],
      hooks: {
        drawClear: [
          (u: uPlot) => {
            const b = bandsRef.current;
            if (!b?.length) return;
            const ctx = u.ctx;
            ctx.save();
            ctx.fillStyle = "rgba(0, 102, 204, 0.08)";
            for (const [a, z] of b) {
              const x0 = u.valToPos(a, "x", true);
              const x1 = u.valToPos(z, "x", true);
              ctx.fillRect(x0, u.bbox.top, x1 - x0, u.bbox.height);
            }
            ctx.restore();
          },
        ],
      },
    };
    const p = new uPlot(opts, data, host.current);
    plot.current = p;
    const ro = new ResizeObserver(() => {
      if (host.current) p.setSize({ width: host.current.clientWidth, height });
    });
    ro.observe(host.current);
    return () => {
      ro.disconnect();
      p.destroy();
      plot.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const p = plot.current;
    if (!p) return;
    p.setData(data, true);
  }, [data, xRange]);

  useEffect(() => {
    plot.current?.redraw(false);
  }, [bands, yRange]);

  return <div ref={host} className="plot" />;
}
