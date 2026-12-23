import type { ReactNode } from "react";
import { rateLimitTotals, type KeyOverview, type RateLimitActivity, type Stats, type StorageReport } from "../../api";
import { bytes, compact, formatRate, type RateSample } from "../../charts";
import { Bars, Meter, RankedBars, Sparkline, Status } from "../../components/Figures";
import { EmptyState, Skeleton, Snippet } from "../../components/Feedback";
import { LineChart } from "../../components/LineChart";
import { diskState, expiryRows } from "../../disk";
import { typeLabel } from "../../keys";
import type { WidgetId } from "../../preferences";
import { buildTarget, nodeSnippet, redisUrlOf } from "../../snippets";
import { WIDGET_TITLES } from "./WidgetFrame";

export interface Loaded<T> { data?: T; error: string | null }

export interface OverviewData {
  stats: Stats;
  rates: RateSample[];
  windowMs: number;
  counts: Loaded<KeyOverview> & { at: number | null; loading: boolean; recount: () => void };
  /** Null on a remote connection, which has no storage report. */
  storage: Loaded<StorageReport> | null;
  /** Null on a remote connection: the most refused keys are only shown where the database lives. */
  rateLimits: Loaded<RateLimitActivity> | null;
}

function Panel({ id, action, children }: { id: WidgetId; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel" aria-label={WIDGET_TITLES[id]}>
      <div className="panel-head"><h2>{WIDGET_TITLES[id]}</h2>{action}</div>
      {children}
    </section>
  );
}

const PageLink = ({ to, children }: { to: string; children: ReactNode }) => <a className="small" href={`#/${to}`}>{children}</a>;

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

function Summary({ stats, rates, counts, storage }: OverviewData) {
  const latest = rates.at(-1);
  const totals = rates.map((sample) => sample.reads + sample.writes + sample.deletes);
  const hits = stats.cacheHits ?? 0;
  const misses = stats.cacheMisses ?? 0;
  const hitRate = hits + misses > 0 ? hits / (hits + misses) : null;
  const cache = storage?.data?.cache;
  const ram = cache?.enabled ? ` · ${bytes(cache.bytes)}${cache.maxBytes ? ` of ${bytes(cache.maxBytes)}` : ""} RAM` : "";
  const namespaces = counts.data ? Object.keys(counts.data.namespaces).length : 0;
  return (
    <section className="kpis" aria-label="Summary">
      <Stat
        label="Keys"
        value={counts.data ? `${compact(counts.data.total)}${counts.data.exact ? "" : "+"}` : "—"}
        detail={counts.data ? `in ${namespaces} namespace${namespaces === 1 ? "" : "s"}` : "counting…"}
      />
      <Stat label="Operations / s" value={latest ? formatRate(totals.at(-1)!) : "—"} detail="reads, writes and deletes">
        <Sparkline values={totals} />
      </Stat>
      <Stat label="Reads" value={compact(stats.reads ?? 0)} detail={latest ? `${formatRate(latest.reads)}/s now` : "since the server started"} />
      <Stat label="Writes" value={compact(stats.writes ?? 0)} detail={latest ? `${formatRate(latest.writes)}/s now` : "since the server started"} />
      <Stat
        label="Reads from RAM"
        value={hitRate !== null ? `${Math.round(hitRate * 100)}%` : cache?.enabled === false ? "Off" : "No reads yet"}
        detail={hitRate !== null
          ? `${compact(hits)} of ${compact(hits + misses)} needed no disk${ram}`
          : cache?.enabled === false ? "Every read goes to disk. Start the server without --cache 0 to change that."
            : "Often-read keys are kept in memory automatically."}
      >
        {hitRate !== null && <Meter value={hitRate} />}
      </Stat>
    </section>
  );
}

function Throughput({ rates, windowMs }: OverviewData) {
  return (
    <section className="panel" aria-label="Throughput">
      <LineChart
        title="Throughput"
        windowMs={windowMs}
        times={rates.map((sample) => sample.at)}
        series={[
          { id: "reads", label: "Reads/s", color: "var(--series-1)", values: rates.map((sample) => sample.reads) },
          { id: "writes", label: "Writes/s", color: "var(--series-2)", values: rates.map((sample) => sample.writes) },
          { id: "deletes", label: "Deletes/s", color: "var(--series-3)", values: rates.map((sample) => sample.deletes) }
        ]}
      />
    </section>
  );
}

function KeyCounts({ counts, kind }: OverviewData & { kind: "types" | "namespaces" }) {
  const { data } = counts;
  return (
    <Panel id={kind} action={kind === "types" && <button type="button" className="ghost small-button" onClick={counts.recount} disabled={counts.loading}>Recount</button>}>
      {!data && (counts.error ? <p className="muted small">Not available right now.</p> : <Skeleton label="Counting keys…" />)}
      {data && data.total === 0 && <EmptyState icon="keys" title="No keys yet"><a href="#/keys">Add your first key</a> or <a href="#/connect">connect an app</a>.</EmptyState>}
      {data && data.total > 0 && (
        <>
          <RankedBars label={WIDGET_TITLES[kind]} unit="keys" maxRows={kind === "types" ? 9 : 6}
            counts={kind === "types" ? Object.fromEntries(Object.entries(data.types).map(([type, count]) => [typeLabel(type), count])) : data.namespaces} />
          <p className="muted small panel-note">
            {data.exact ? "" : "These are minimums: counting stopped at 50,000 stored records. "}
            {kind === "types"
              ? `A hash or sorted set counts as one key.${counts.at ? ` Counted at ${new Date(counts.at).toLocaleTimeString("en-GB")}.` : ""}`
              : "Each allowed server writes to its own namespace. Local is this server's own data."}
          </p>
        </>
      )}
    </Panel>
  );
}

/** The widgets that read the storage report share its loading, error and remote states. */
function StoragePanel({ id, storage, to, linkText, children }: {
  id: WidgetId;
  storage: OverviewData["storage"];
  to?: string;
  linkText?: string;
  children: (report: StorageReport) => ReactNode;
}) {
  return (
    <Panel id={id} action={storage?.data && to && <PageLink to={to}>{linkText}</PageLink>}>
      {!storage && <p className="muted small">A remote connection can't see this. Open the dashboard of the server that owns the data.</p>}
      {storage && !storage.data && (storage.error ? <p className="muted small">Couldn't load this: {storage.error}</p> : <Skeleton />)}
      {storage?.data && children(storage.data)}
    </Panel>
  );
}

function StorageUsed({ storage }: OverviewData) {
  return (
    <StoragePanel id="storage" storage={storage} to="storage" linkText="See what uses it">
      {({ usage, disk, health }) => {
        const state = diskState(disk, health);
        return (
          <>
            <p className="figure-line"><strong>{bytes(usage.disk.totalBytes)}</strong> <span className="muted">on disk</span></p>
            {state && (
              <>
                <Meter value={state.ratio} tone={state.tone === "good" ? "normal" : state.tone} />
                <p className="meter-caption small"><span>{bytes(state.free)} free of {bytes(state.total)} on this disk</span><Status tone={state.tone}>{state.text}</Status></p>
              </>
            )}
            <p className="muted small panel-note">Keys and values add up to {usage.exact ? "" : "at least "}{bytes(usage.logicalBytes)} before compression.</p>
          </>
        );
      }}
    </StoragePanel>
  );
}

function Expiring({ storage }: OverviewData) {
  return (
    <StoragePanel id="expiring" storage={storage} to="storage" linkText="More detail">
      {({ usage }) => (
        <>
          <Bars label="Records by time left" rows={expiryRows(usage.expiry)} />
          <p className="muted small panel-note">
            {usage.exact ? "" : "These are minimums: counting stopped early. "}Hash fields and sorted-set members count one by one.
          </p>
        </>
      )}
    </StoragePanel>
  );
}

function Cache({ storage, stats }: OverviewData) {
  return (
    <StoragePanel id="cache" storage={storage} to="storage" linkText="Cache detail">
      {({ cache }) => !cache.enabled
        ? <EmptyState icon="storage" title="The cache is off">Restart the server without <code>--cache 0</code> to keep the most-used keys in memory.</EmptyState>
        : (
          <>
            <p className="figure-line"><strong>{bytes(cache.bytes)}</strong> <span className="muted">{cache.maxBytes ? `of ${bytes(cache.maxBytes)} RAM` : "of RAM"}</span></p>
            <Meter value={cache.maxBytes ? cache.bytes / cache.maxBytes : cache.maxEntries ? cache.entries / cache.maxEntries : 0} />
            <dl className="facts panel-note">
              <div><dt>Values kept</dt><dd>{compact(cache.entries)}</dd></div>
              <div><dt>Read from RAM</dt><dd>{compact(stats.cacheHits ?? 0)}</dd></div>
              <div><dt>Not in RAM</dt><dd>{compact(stats.cacheMisses ?? 0)}</dd></div>
            </dl>
          </>
        )}
    </StoragePanel>
  );
}

function Activity({ stats }: OverviewData) {
  return (
    <Panel id="activity">
      <dl className="facts">
        <div><dt>Bytes read</dt><dd>{bytes(stats.bytesRead ?? 0)}</dd></div>
        <div><dt>Bytes written</dt><dd>{bytes(stats.bytesWritten ?? 0)}</dd></div>
        <div><dt>Deletes</dt><dd>{compact(stats.deletes ?? 0)}</dd></div>
        <div><dt>Expired keys</dt><dd>{compact(stats.expiredKeys ?? 0)}</dd></div>
        <div><dt>Expiry sweeps</dt><dd>{compact(stats.ttlCleanupRuns ?? 0)}</dd></div>
        <div><dt>Removed by sweeps</dt><dd>{compact(stats.ttlCleanupKeysDeleted ?? 0)}</dd></div>
        <div><dt>Open connections</dt><dd>{compact(stats.activeConnections ?? 0)}</dd></div>
      </dl>
    </Panel>
  );
}

function RateLimits({ stats, rateLimits }: OverviewData) {
  const totals = rateLimitTotals(stats) ?? { checks: 0, refused: 0 };
  const share = totals.checks > 0 ? (totals.refused / totals.checks) * 100 : 0;
  const top = rateLimits?.data?.topRefused ?? [];
  return (
    <Panel id="ratelimits" action={<PageLink to="keys?type=ratelimit">Rate-limit keys</PageLink>}>
      <p className="figure-line">
        <strong>{totals.checks.toLocaleString("en-US")} checks</strong> <span className="muted">· {share.toFixed(1)}% refused since the server started</span>
      </p>
      {top.length > 0 && (
        <dl className="facts panel-note" aria-label="Most refused">
          {top.map((entry) => (
            <div key={`${entry.namespace}:${entry.key}`}>
              <dt className="mono">{entry.namespace !== "Local" && <span className="muted">{entry.namespace} › </span>}{entry.key}</dt>
              <dd>{compact(entry.refused)}</dd>
            </div>
          ))}
        </dl>
      )}
      {rateLimits?.error && <p className="muted small">Couldn't load the most refused keys: {rateLimits.error}</p>}
    </Panel>
  );
}

function ConnectApp() {
  return (
    <Panel id="connect" action={<PageLink to="connect">All languages</PageLink>}>
      <div className="snippet-pair">
        <Snippet title="Node.js" code={nodeSnippet(buildTarget(window.location))} />
        <Snippet title="Any Redis library" code={`# Open already if SSDiskDB runs as a service\nnpx ssdiskdb start --resp-port 6379\n\n# Then point your library at\n${redisUrlOf(buildTarget(window.location))}`} />
      </div>
    </Panel>
  );
}

export function Widget({ id, data }: { id: WidgetId; data: OverviewData }) {
  switch (id) {
    case "summary": return <Summary {...data} />;
    case "throughput": return <Throughput {...data} />;
    case "storage": return <StorageUsed {...data} />;
    case "types": return <KeyCounts {...data} kind="types" />;
    case "namespaces": return <KeyCounts {...data} kind="namespaces" />;
    case "expiring": return <Expiring {...data} />;
    case "cache": return <Cache {...data} />;
    case "activity": return <Activity {...data} />;
    case "ratelimits": return <RateLimits {...data} />;
    case "connect": return <ConnectApp />;
  }
}
