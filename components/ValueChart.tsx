"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { indiaTime, money, signedMoney } from "@/lib/format";

export interface Point { t: string; v: number }

const PAD = { top: 16, right: 16, bottom: 28, left: 74 };

/** Portfolio value over time, with the starting value as a reference line. */
export function ValueChart({ points, start, label, compact = false }: { points: Point[]; start: number; label: string; compact?: boolean }) {
  const H = compact ? 190 : 240;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [at, setAt] = useState<number | null>(null);

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(260, e.contentRect.width)));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  if (!points.length) return <p className="empty">The chart starts after the first run.</p>;

  const times = points.map((p) => new Date(p.t).getTime());
  const values = [...points.map((p) => p.v), start];
  const spread = Math.max(Math.max(...values) - Math.min(...values), start * 0.01);
  const middle = (Math.max(...values) + Math.min(...values)) / 2;
  const [lo, hi] = [middle - spread * 0.65, middle + spread * 0.65];
  const right = width - PAD.right;
  const span = times.at(-1)! - times[0];
  const x = (i: number) => (span ? PAD.left + ((times[i] - times[0]) / span) * (right - PAD.left) : (PAD.left + right) / 2);
  const y = (v: number) => PAD.top + ((hi - v) / (hi - lo)) * (H - PAD.top - PAD.bottom);
  // Round gridline values: steps of 1, 2 or 5 times a power of ten.
  const rough = (hi - lo) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const first = Math.ceil(lo / step);
  const ticks = Array.from({ length: Math.floor(hi / step) - first + 1 }, (_, i) => (first + i) * step);
  const digits = step < 1 ? 2 : 0;
  const dateTicks = points.length > 1 ? [0, points.length - 1] : [0];

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(points.reduce((best, _, i) => (Math.abs(x(i) - px) < Math.abs(x(best) - px) ? i : best), 0));
  };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.min(points.length - 1, Math.max(0, (i ?? points.length - 1) + step)));
  };

  return (
    <div className="chart" ref={box}>
      <svg
        width={width} height={H} role="img" tabIndex={0}
        aria-label={`${label}: ${money(points.at(-1)!.v)} at the latest reading, started at ${money(start)}. Use the left and right arrow keys to read each point.`}
        onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onKeyDown={keys} onBlur={() => setAt(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={right} y1={y(v)} y2={y(v)} className="grid" />
            <text x={PAD.left - 10} y={y(v) + 4} textAnchor="end">{money(v, digits)}</text>
          </g>
        ))}
        <line x1={PAD.left} x2={right} y1={y(start)} y2={y(start)} className="start" />
        {dateTicks.map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={points.length === 1 ? "middle" : i ? "end" : "start"}>{indiaTime(points[i].t)}</text>
        ))}
        {at !== null && <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={H - PAD.bottom} className="cross" />}
        <path d={points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.v)}`).join("")} className="line" />
        <circle cx={x(at ?? points.length - 1)} cy={y(points[at ?? points.length - 1].v)} r={5} className="dot" />
      </svg>
      {at !== null && (
        <div className="tip" style={{ left: Math.min(Math.max(x(at), 90), width - 90) }}>
          <strong>{money(points[at].v)}</strong>
          <span>{signedMoney(points[at].v - start)} since the start</span>
          <span>{indiaTime(points[at].t)}</span>
        </div>
      )}
      <p className="key"><span className="dash" /> Dashed line: starting value, {money(start)}</p>
      {!compact && <details>
        <summary>Show these figures as a table</summary>
        <table>
          <thead><tr><th>Time (India)</th><th className="num">Value</th></tr></thead>
          <tbody>{[...points].reverse().map((p) => <tr key={p.t}><td>{indiaTime(p.t)}</td><td className="num">{money(p.v)}</td></tr>)}</tbody>
        </table>
      </details>}
    </div>
  );
}
