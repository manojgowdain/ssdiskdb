import type { Stats } from "../../api";

interface Interval {
  operationsPerSecond?: number;
  p50Ms?: number;
  p95Ms?: number;
  p99Ms?: number;
  cacheHitPercent?: number;
  cpuPercent?: number;
  residentBytes?: number;
  ioReadBytesPerSecond?: number;
  ioWriteBytesPerSecond?: number;
  ioKind?: string;
}

export function EnginePerformance({ stats }: { stats: Stats | null | undefined }) {
  const interval = (stats as { interval?: Interval } | undefined)?.interval;
  if (!interval) return null;
  const number = (value: number | undefined, unit: string, divisor = 1) =>
    typeof value === "number" ? (value / divisor).toLocaleString(undefined, { maximumFractionDigits: 3 }) + unit : "—";
  const rows = [
    ["Operations per second", number(interval.operationsPerSecond, "")],
    ["P50 latency", number(interval.p50Ms, " ms")],
    ["P95 latency", number(interval.p95Ms, " ms")],
    ["P99 latency", number(interval.p99Ms, " ms")],
    ["Cache hit rate", number(interval.cacheHitPercent, "%")],
    ["Engine CPU", number(interval.cpuPercent, "%")],
    ["Resident memory", number(interval.residentBytes, " MiB", 1048576)],
    ["I/O read", number(interval.ioReadBytesPerSecond, " KiB/s", 1024)],
    ["I/O write", number(interval.ioWriteBytesPerSecond, " KiB/s", 1024)]
  ];
  return <section className="panel" aria-label="Engine performance">
    <h2>Engine performance</h2>
    <dl className="facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <p className="muted small">I/O source: {interval.ioKind}. A dash means no sample is available.</p>
  </section>;
}
