import { compact } from "../charts";

/**
 * One bar per row, largest first, on a shared baseline, with each value printed
 * at its bar's tip. Rows past `maxRows` fold into "Other".
 */
export function RankedBars({ label, counts, maxRows = 8, unit }: {
  label: string;
  counts: Record<string, number>;
  maxRows?: number;
  unit: string;
}) {
  const sorted = Object.entries(counts)
    .filter(([, value]) => value > 0)
    .sort(([nameA, a], [nameB, b]) => b - a || nameA.localeCompare(nameB));
  const rows = sorted.length > maxRows
    ? [...sorted.slice(0, maxRows - 1), ["Other", sorted.slice(maxRows - 1).reduce((sum, [, value]) => sum + value, 0)] as [string, number]]
    : sorted;
  const largest = Math.max(1, ...rows.map(([, value]) => value));
  const total = rows.reduce((sum, [, value]) => sum + value, 0);
  if (rows.length === 0) return <p className="muted small">No keys yet.</p>;
  return (
    <ul className="bars" aria-label={label}>
      {rows.map(([name, value]) => (
        <li key={name} title={`${name}: ${value.toLocaleString("en-US")} ${unit} (${Math.round((value / total) * 100)}%)`}>
          <span className="bar-name">{name}</span>
          <span className="bar-track" aria-hidden="true"><span className="bar-fill" style={{ width: `${(value / largest) * 100}%` }} /></span>
          <span className="bar-value">{compact(value)}</span>
        </li>
      ))}
    </ul>
  );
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
export function Meter({ value }: { value: number }) {
  return (
    <span className="meter" aria-hidden="true">
      <span className="meter-fill" style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
    </span>
  );
}
