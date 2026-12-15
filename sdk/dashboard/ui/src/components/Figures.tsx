import type { ReactNode } from "react";
import { compact } from "../charts";
import { Icon } from "./Icon";

export interface BarRow { name: string; value: number; detail?: string }

/** One bar per row on a shared baseline, in the order given, with each value printed beside its bar. */
export function Bars({ label, rows, format = compact, empty = "Nothing here yet." }: {
  label: string;
  rows: BarRow[];
  format?: (value: number) => string;
  empty?: ReactNode;
}) {
  const largest = Math.max(1, ...rows.map((row) => row.value));
  if (rows.length === 0) return <p className="muted small">{empty}</p>;
  return (
    <ul className="bars" aria-label={label}>
      {rows.map(({ name, value, detail }) => (
        <li key={name} title={detail ? `${name}: ${detail}` : undefined}>
          <span className="bar-name">{name}</span>
          <span className="bar-track">
            <span className={value > 0 ? "bar-fill" : "bar-fill none"} style={{ width: `calc((100% - 5.2rem) * ${value / largest})` }} aria-hidden="true" />
            <span className="bar-value">{format(value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Bars ranked largest first. Rows past `maxRows` fold into "Other". */
export function RankedBars({ label, counts, maxRows = 8, unit, format, empty = "No keys yet." }: {
  label: string;
  counts: Record<string, number>;
  maxRows?: number;
  /** What is counted, for the tooltip. Leave it out when `format` already says it. */
  unit?: string;
  format?: (value: number) => string;
  empty?: ReactNode;
}) {
  const sorted = Object.entries(counts)
    .filter(([, value]) => value > 0)
    .sort(([nameA, a], [nameB, b]) => b - a || nameA.localeCompare(nameB));
  const shown = sorted.length > maxRows
    ? [...sorted.slice(0, maxRows - 1), ["Other", sorted.slice(maxRows - 1).reduce((sum, [, value]) => sum + value, 0)] as [string, number]]
    : sorted;
  const total = shown.reduce((sum, [, value]) => sum + value, 0);
  const exact = format ?? ((value: number) => value.toLocaleString("en-US"));
  const rows = shown.map(([name, value]) => ({
    name, value, detail: `${exact(value)}${unit ? ` ${unit}` : ""} (${Math.round((value / total) * 100)}%)`
  }));
  return <Bars label={label} rows={rows} format={format} empty={empty} />;
}

/** A small trend line; the latest point is marked in the accent colour. */
export function Sparkline({ values, width = 120, height = 36 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <span className="sparkline" style={{ height }} aria-hidden="true" />;
  const max = Math.max(...values) || 1;
  const step = (width - 8) / (values.length - 1);
  const points = values.map((value, index) => [4 + index * step, height - 5 - (value / max) * (height - 10)] as const);
  const [lastX, lastY] = points.at(-1)!;
  return (
    <svg className="sparkline" width={width} height={height} aria-hidden="true">
      <polyline points={points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ")} />
      <circle cx={lastX} cy={lastY} r={4} />
    </svg>
  );
}

/** A ratio from 0 to 1 against a track of the same hue. */
export function Meter({ value, tone = "normal" }: { value: number; tone?: "normal" | "warning" | "critical" }) {
  return (
    <span className={`meter ${tone}`} aria-hidden="true">
      <span className="meter-fill" style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
    </span>
  );
}

export type Tone = "good" | "warning" | "critical";

/** A state in words with its icon; the colour only repeats what the text says. */
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`status ${tone}`}>
      <Icon name={tone === "good" ? "check" : tone} size={16} />
      {children}
    </span>
  );
}
