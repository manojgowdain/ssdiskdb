import { useEffect, useState } from "react";
import type { Stats } from "../../api";
import { LineChart } from "../../components/LineChart";
import { Notice } from "../../components/Notice";
import { EngineComparison } from "./EngineComparison";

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

interface PerfPoint {
  at: number;
  ops?: number;
  p50?: number;
  p95?: number;
  p99?: number;
  cacheHit?: number;
  cpu?: number;
  residentMiB?: number;
  ioReadKiB?: number;
  ioWriteKiB?: number;
}

const MAX_POINTS = 120;
const WINDOW_MS = 10 * 60_000;
const perfHistory: { source: string; points: PerfPoint[] } = { source: "", points: [] };

const withUnit = (unit: string) => (value: number) =>
  `${value.toLocaleString(undefined, { maximumFractionDigits: value >= 100 ? 0 : 2 })}${unit}`;

const seriesOf = (points: PerfPoint[], pick: (p: PerfPoint) => number | undefined) =>
  points.map((p) => pick(p) ?? 0);

/** Reset performance chart history (used by tests and when changing targets). */
export function resetPerformanceHistory() {
  perfHistory.source = "";
  perfHistory.points = [];
}

export function EnginePerformance({
  stats,
  disconnected = false,
  source = "local",
  windowMs = WINDOW_MS
}: {
  stats: Stats | null | undefined;
  disconnected?: boolean;
  source?: string;
  windowMs?: number;
}) {
  const interval = (stats as { interval?: Interval } | undefined)?.interval;
  const sampledAt = (stats as { performance?: { sampledAtMs?: number } } | undefined)?.performance?.sampledAtMs;
  const [points, setPoints] = useState<PerfPoint[]>(() => (perfHistory.source === source ? perfHistory.points : []));

  const [comparing, setComparing] = useState(false);

  useEffect(() => {
    if (perfHistory.source !== source) {
      perfHistory.source = source;
      perfHistory.points = [];
    }
    if (!interval) {
      setPoints([...perfHistory.points]);
      return;
    }
    const at = typeof sampledAt === "number" && sampledAt > 0 ? sampledAt : Date.now();
    const last = perfHistory.points.at(-1);
    if (!last || at > last.at) {
      const next: PerfPoint = {
        at,
        ops: interval.operationsPerSecond,
        p50: interval.p50Ms,
        p95: interval.p95Ms,
        p99: interval.p99Ms,
        cacheHit: interval.cacheHitPercent,
        cpu: interval.cpuPercent,
        residentMiB: typeof interval.residentBytes === "number" ? interval.residentBytes / 1048576 : undefined,
        ioReadKiB: typeof interval.ioReadBytesPerSecond === "number" ? interval.ioReadBytesPerSecond / 1024 : undefined,
        ioWriteKiB: typeof interval.ioWriteBytesPerSecond === "number" ? interval.ioWriteBytesPerSecond / 1024 : undefined
      };
      perfHistory.points = [...perfHistory.points, next].slice(-MAX_POINTS);
    }
    setPoints([...perfHistory.points]);
  }, [interval, sampledAt, source]);

  if (!interval && !disconnected) return null;

  const format = (value: number | undefined, unit: string, divisor = 1) =>
    typeof value === "number" ? (value / divisor).toLocaleString(undefined, { maximumFractionDigits: 3 }) + unit : "—";

  const hits = stats?.cacheHits ?? 0;
  const lookups = hits + (stats?.cacheMisses ?? 0);
  // Without reads since the last sample, the share since the server started.
  const share = interval?.cacheHitPercent ?? (lookups > 0 ? (100 * hits) / lookups : undefined);
  const readsFromRam = share === undefined ? "No reads yet" : format(share, "%");
  const rows = [
    ["Operations per second", format(interval?.operationsPerSecond, " ops/s")],
    ["P50 latency", format(interval?.p50Ms, " ms")],
    ["P95 latency", format(interval?.p95Ms, " ms")],
    ["P99 latency", format(interval?.p99Ms, " ms")],
    ["Reads from RAM", readsFromRam],
    ["Engine CPU", format(interval?.cpuPercent, "%")],
    ["Resident memory", format(interval?.residentBytes, " MiB", 1048576)],
    ["I/O read", format(interval?.ioReadBytesPerSecond, " KiB/s", 1024)],
    ["I/O write", format(interval?.ioWriteBytesPerSecond, " KiB/s", 1024)]
  ];

  // An interval without reads has no share of its own: keep the one before it.
  let lastShare: number | undefined;
  const fromRam = points.map((p) => (lastShare = p.cacheHit ?? lastShare) ?? 0);
  const everRead = points.some((p) => p.cacheHit !== undefined);
  const times = points.map((p) => p.at);
  const idle = points.length > 0 && points.every((p) => (p.ops ?? 0) === 0);

  return (
    <section className="panel" aria-label="Engine performance">
      <div className="panel-head">
        <h2>Engine performance</h2>
        {disconnected ? (
          <span className="badge warn">Disconnected</span>
        ) : idle ? (
          <span className="muted small">Idle (0 ops/s)</span>
        ) : null}
        <div className="tabs" role="group" aria-label="Performance view">
          <button type="button" aria-pressed={!comparing} onClick={() => setComparing(false)}>Live</button>
          <button type="button" aria-pressed={comparing} onClick={() => setComparing(true)}>Rust engine vs 0.5</button>
        </div>
      </div>
      {disconnected && (
        <Notice kind="error">Lost connection to the engine metrics endpoint. Showing the last received sample.</Notice>
      )}
      {comparing ? <EngineComparison live={interval} /> : <>
      <dl className="facts">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="perf-charts">
        <LineChart
          title="Operations per second"
          times={times}
          windowMs={windowMs}
          height={180}
          formatValue={withUnit(" ops/s")}
          series={[{ id: "ops", label: "ops/s", color: "var(--accent, #2563eb)", values: seriesOf(points, (p) => p.ops) }]}
        />
        <LineChart
          title="Latency percentiles"
          times={times}
          windowMs={windowMs}
          height={180}
          formatValue={withUnit(" ms")}
          series={[
            { id: "p50", label: "p50", color: "#16a34a", values: seriesOf(points, (p) => p.p50) },
            { id: "p95", label: "p95", color: "#d97706", values: seriesOf(points, (p) => p.p95) },
            { id: "p99", label: "p99", color: "#dc2626", values: seriesOf(points, (p) => p.p99) }
          ]}
        />
        <LineChart
          title={everRead ? "Reads from RAM and CPU" : "CPU"}
          times={times}
          windowMs={windowMs}
          height={180}
          formatValue={withUnit("%")}
          series={[
            ...(everRead ? [{ id: "cache", label: "Reads from RAM %", color: "#0ea5e9", values: fromRam }] : []),
            { id: "cpu", label: "CPU %", color: "#9333ea", values: seriesOf(points, (p) => p.cpu) }
          ]}
        />
        <LineChart
          title="Resident memory"
          times={times}
          windowMs={windowMs}
          height={180}
          formatValue={withUnit(" MiB")}
          series={[{ id: "rss", label: "Resident RAM", color: "#0f766e", values: seriesOf(points, (p) => p.residentMiB) }]}
        />
        <LineChart
          title="Disk / process I/O"
          times={times}
          windowMs={windowMs}
          height={180}
          formatValue={withUnit(" KiB/s")}
          series={[
            { id: "read", label: "Read", color: "#2563eb", values: seriesOf(points, (p) => p.ioReadKiB) },
            { id: "write", label: "Write", color: "#ea580c", values: seriesOf(points, (p) => p.ioWriteKiB) }
          ]}
        />
      </div>
      <p className="muted small">
        I/O source: {interval?.ioKind ?? "unavailable"}. A dash means no sample is available.
      </p>
      </>}
    </section>
  );
}
