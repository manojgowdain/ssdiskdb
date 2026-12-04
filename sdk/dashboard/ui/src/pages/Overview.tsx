import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { bytes, compact, formatRate, toRate, type CounterSnapshot, type RateSample } from "../charts";
import { Meter, RankedBars, Sparkline } from "../components/Figures";
import { LineChart } from "../components/LineChart";
import { Notice } from "../components/Notice";
import { useLoader } from "../session";

const SAMPLE_MS = 2_000;
const WINDOW_MS = 120_000;
const RECOUNT_MS = 30_000;

// Samples outlive the page, so leaving the Overview and coming back keeps the chart.
const history: { last: CounterSnapshot | null; rates: RateSample[] } = { last: null, rates: [] };

/** Calls `callback` every `ms` while `running`, always the latest callback. */
function useInterval(callback: () => void, ms: number, running = true) {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => latest.current(), ms);
    return () => window.clearInterval(timer);
  }, [ms, running]);
}

function Stat({ label, value, detail, children }: { label: string; value: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="kpi" role="group" aria-label={label}>
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
      {children}
      {detail && <span className="kpi-detail">{detail}</span>}
    </div>
  );
}

export function Overview() {
  const [live, setLive] = useState(true);
  const { data: stats, error, reload } = useLoader(() => api.stats(), []);
  const counts = useLoader(() => api.overview(), []);
  const [rates, setRates] = useState<RateSample[]>(history.rates);
  const [countedAt, setCountedAt] = useState<number | null>(null);

  useInterval(reload, SAMPLE_MS, live);
  useInterval(counts.reload, RECOUNT_MS, live);

  useEffect(() => {
    if (counts.data) setCountedAt(Date.now());
  }, [counts.data]);

  // Each stats reply is a snapshot of cumulative counters; two of them make one rate sample.
  useEffect(() => {
    if (!stats) return;
    const snapshot = { at: Date.now(), reads: stats.reads ?? 0, writes: stats.writes ?? 0, deletes: stats.deletes ?? 0 };
    if (history.last && snapshot.at - history.last.at < SAMPLE_MS / 2) return;
    const rate = history.last ? toRate(history.last, snapshot) : null;
    history.last = snapshot;
    if (rate) history.rates = [...history.rates, rate].filter((sample) => sample.at >= snapshot.at - WINDOW_MS);
    setRates(history.rates);
  }, [stats]);

  if (error && !stats) return <Notice kind="error">{error}</Notice>;
  if (!stats) return <p role="status">Loading…</p>;

  const latest = rates.at(-1);
  const totals = rates.map((sample) => sample.reads + sample.writes + sample.deletes);
  const lookups = (stats.cacheHits ?? 0) + (stats.cacheMisses ?? 0);
  const hitRate = lookups ? (stats.cacheHits ?? 0) / lookups : null;
  const overview = counts.data;
  const namespaceCount = overview ? Object.keys(overview.namespaces).length : 0;

  return (
    <div className="overview">
      <div className="overview-bar">
        <span className="live small">
          <span className={live ? "live-dot" : "live-dot paused"} aria-hidden="true" />
          {live ? "Live" : "Paused"} <span className="muted">· updates every {SAMPLE_MS / 1000} s</span>
        </span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={() => setLive(!live)}>{live ? "Pause" : "Resume"}</button>
      </div>
      <Notice kind="error">{error}</Notice>

      <section className="kpis" aria-label="Summary">
        <Stat
          label="Keys"
          value={overview ? `${compact(overview.total)}${overview.exact ? "" : "+"}` : "—"}
          detail={overview ? `in ${namespaceCount} namespace${namespaceCount === 1 ? "" : "s"}` : undefined}
        />
        <Stat label="Operations / s" value={latest ? formatRate(totals.at(-1)!) : "—"} detail="reads, writes and deletes">
          <Sparkline values={totals} />
        </Stat>
        <Stat label="Reads" value={compact(stats.reads ?? 0)} detail={latest ? `${formatRate(latest.reads)}/s now` : undefined} />
        <Stat label="Writes" value={compact(stats.writes ?? 0)} detail={latest ? `${formatRate(latest.writes)}/s now` : undefined} />
        <Stat
          label="Cache hit rate"
          value={hitRate === null ? "Off" : `${Math.round(hitRate * 100)}%`}
          detail={hitRate === null
            ? "No lookups yet. Start the server with --cache <entries> (or SSDISKDB_CACHE_ENTRIES) to keep hot keys in RAM."
            : `${compact(stats.cacheHits ?? 0)} hits · ${compact(stats.cacheMisses ?? 0)} misses`}
        >
          {hitRate !== null && <Meter value={hitRate} />}
        </Stat>
      </section>

      <section className="panel">
        <LineChart
          title="Throughput"
          windowMs={WINDOW_MS}
          times={rates.map((sample) => sample.at)}
          series={[
            { id: "reads", label: "Reads/s", color: "var(--series-1)", values: rates.map((sample) => sample.reads) },
            { id: "writes", label: "Writes/s", color: "var(--series-2)", values: rates.map((sample) => sample.writes) },
            { id: "deletes", label: "Deletes/s", color: "var(--series-3)", values: rates.map((sample) => sample.deletes) }
          ]}
        />
      </section>

      {counts.error && !overview && <p className="panel muted small">Couldn't count the keys: {counts.error}</p>}
      <div className="overview-grid">
        {overview && (["types", "namespaces"] as const).map((kind) => {
          const title = kind === "types" ? "Keys by type" : "Keys by namespace";
          return (
            <section className="panel" key={kind}>
              <div className="panel-head">
                <h2>{title}</h2>
                {kind === "types" && (
                  <button type="button" className="ghost small-button" onClick={counts.reload} disabled={counts.loading}>Recount</button>
                )}
              </div>
              <RankedBars label={title} counts={overview[kind]} unit="keys" maxRows={kind === "types" ? 9 : 6} />
              {kind === "types" && (
                <p className="muted small panel-note">
                  {overview.exact ? "" : "Counted the first 50,000 stored records. "}
                  A hash or sorted set counts as one key.{countedAt ? ` Counted at ${new Date(countedAt).toLocaleTimeString("en-GB")}.` : ""}
                </p>
              )}
            </section>
          );
        })}
      </div>

      <section className="panel">
        <div className="panel-head"><h2>Storage and expiry</h2></div>
        <dl className="facts">
          <div><dt>Bytes read</dt><dd>{bytes(stats.bytesRead ?? 0)}</dd></div>
          <div><dt>Bytes written</dt><dd>{bytes(stats.bytesWritten ?? 0)}</dd></div>
          <div><dt>Deletes</dt><dd>{compact(stats.deletes ?? 0)}</dd></div>
          <div><dt>Expired keys</dt><dd>{compact(stats.expiredKeys ?? 0)}</dd></div>
          <div><dt>TTL sweeps</dt><dd>{compact(stats.ttlCleanupRuns ?? 0)}</dd></div>
          <div><dt>Keys removed by sweeps</dt><dd>{compact(stats.ttlCleanupKeysDeleted ?? 0)}</dd></div>
          <div><dt>Active connections</dt><dd>{compact(stats.activeConnections ?? 0)}</dd></div>
        </dl>
      </section>
    </div>
  );
}
