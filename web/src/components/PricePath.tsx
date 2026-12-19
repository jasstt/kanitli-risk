"use client";

// Price path of both assets through one scenario: each step has a shock (market move) followed by
// a cascade (liquidation sales pushing the pool price further down). Values are % of start price.
import { useState } from "react";
import type { TraceStep } from "@/engine/model";
import { ASSETS } from "@/engine/config";

const W = 760;
const H = 250;
const PAD = { l: 44, r: 130, t: 16, b: 34 };
const NAMES = ASSETS;

export interface PricePoint {
  x: number; // 0, 1a, 1b, ... as 0..2T
  label: string;
  pct: [number, number];
}

export function tracePoints(trace: TraceStep[], start: [bigint, bigint]): PricePoint[] {
  const pct = (p: [bigint, bigint]): [number, number] => [
    Number((p[0] * 1_000_000n) / start[0]) / 10_000,
    Number((p[1] * 1_000_000n) / start[1]) / 10_000,
  ];
  const pts: PricePoint[] = [{ x: 0, label: "Başlangıç", pct: [100, 100] }];
  trace.forEach((s, t) => {
    pts.push({ x: 2 * t + 1, label: `Gün ${t + 1}: piyasa düşüşü`, pct: pct(s.afterShock) });
    pts.push({
      x: 2 * t + 2,
      label: `Gün ${t + 1}: domino (${s.liquidations} tasfiye)`,
      pct: pct(s.afterCascade),
    });
  });
  return pts;
}

export function PricePath({ points }: { points: PricePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const maxX = points[points.length - 1].x;
  const minPct = Math.min(...points.flatMap((p) => p.pct));
  const lo = Math.max(0, Math.floor((minPct - 5) / 10) * 10);
  const sx = (x: number) => PAD.l + (x / maxX) * (W - PAD.l - PAD.r);
  const sy = (v: number) => PAD.t + ((100 - v) / (100 - lo)) * (H - PAD.t - PAD.b);
  const ticks = [];
  for (let v = 100; v >= lo; v -= 10) ticks.push(v);
  const last = points[points.length - 1];
  // keep the two end labels apart
  let ly = [sy(last.pct[0]), sy(last.pct[1])];
  if (Math.abs(ly[0] - ly[1]) < 16) {
    const mid = (ly[0] + ly[1]) / 2;
    ly = ly[0] <= ly[1] ? [mid - 8, mid + 8] : [mid + 8, mid - 8];
  }

  return (
    <div className="viz-root relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Senaryodaki fiyat yolu">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(v)} y2={sy(v)} stroke="var(--grid)" strokeWidth={1} />
            <text x={PAD.l - 6} y={sy(v) + 4} textAnchor="end" fontSize={11} fill="var(--text-secondary)">
              %{v}
            </text>
          </g>
        ))}
        {Array.from({ length: maxX / 2 }, (_, t) => (
          <text
            key={t}
            x={(sx(2 * t + 1) + sx(2 * t + 2)) / 2}
            y={H - 12}
            textAnchor="middle"
            fontSize={11}
            fill="var(--text-secondary)"
          >
            Gün {t + 1}
          </text>
        ))}
        {[0, 1].map((k) => (
          <polyline
            key={k}
            fill="none"
            stroke={`var(--series-${k + 1})`}
            strokeWidth={2}
            strokeLinejoin="round"
            points={points.map((p) => `${sx(p.x)},${sy(p.pct[k])}`).join(" ")}
          />
        ))}
        {points.map((p, i) =>
          [0, 1].map((k) => (
            <circle
              key={`${i}-${k}`}
              cx={sx(p.x)}
              cy={sy(p.pct[k])}
              r={hover === i ? 5 : 4}
              fill={`var(--series-${k + 1})`}
              stroke="var(--surface-1)"
              strokeWidth={2}
            />
          )),
        )}
        {[0, 1].map((k) => (
          <text key={k} x={W - PAD.r + 8} y={ly[k] + 4} fontSize={12} fill="var(--text-primary)">
            {NAMES[k]} %{last.pct[k].toFixed(1)}
          </text>
        ))}
        {hover !== null && (
          <line
            x1={sx(points[hover].x)}
            x2={sx(points[hover].x)}
            y1={PAD.t}
            y2={H - PAD.b}
            stroke="var(--text-secondary)"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        )}
        {points.map((p, i) => (
          <rect
            key={i}
            x={sx(p.x) - (W - PAD.l - PAD.r) / maxX / 2}
            y={PAD.t}
            width={(W - PAD.l - PAD.r) / maxX}
            height={H - PAD.t - PAD.b}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          />
        ))}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute rounded-md border px-3 py-2 text-xs shadow-sm"
          style={{
            left: `${(sx(points[hover].x) / W) * 100}%`,
            top: 0,
            transform: sx(points[hover].x) > W / 2 ? "translateX(-105%)" : "translateX(8px)",
            background: "var(--surface-1)",
            borderColor: "var(--grid)",
            color: "var(--text-primary)",
          }}
        >
          <div className="mb-1 font-medium">{points[hover].label}</div>
          {[0, 1].map((k) => (
            <div key={k} className="flex items-center gap-2">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: `var(--series-${k + 1})` }} />
              {NAMES[k]}: %{points[hover].pct[k].toFixed(1)}
            </div>
          ))}
        </div>
      )}
      <table className="sr-only">
        <caption>Fiyat yolu (başlangıç fiyatının yüzdesi)</caption>
        <thead>
          <tr>
            <th>Nokta</th>
            <th>{NAMES[0]}</th>
            <th>{NAMES[1]}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}>
              <td>{p.label}</td>
              <td>{p.pct[0].toFixed(1)}</td>
              <td>{p.pct[1].toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
