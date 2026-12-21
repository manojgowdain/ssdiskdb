import { useRef, useState, type ReactNode } from "react";
import { api, type StorageReport, type UsageGroup } from "../api";
import { bytes, compact } from "../charts";
import { EmptyState, Skeleton } from "../components/Feedback";
import { Bars, Meter, RankedBars, Status } from "../components/Figures";
import { Icon } from "../components/Icon";
import { Notice } from "../components/Notice";
import { diskState, expiryRows } from "../disk";
import { plural, typeLabel } from "../keys";
import { useLoader, useSession } from "../session";
import { ago, duration } from "../time";
import { Maintenance } from "./storage/Maintenance";

export function Storage() {
  const { session } = useSession();
  const fresh = useRef(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const { data, error, loading, reload } = useLoader(async () => {
    const report = await api.storage(fresh.current);
    setCheckedAt(Date.now());
    return report;
  }, []);
  const recount = () => { fresh.current = true; reload(); };

  if (!data) {
    if (error) return <Notice kind="error">Couldn't load the storage report: {error}</Notice>;
    return <div className="panel"><Skeleton lines={8} label="Adding up what is stored. This takes longer on a big database." /></div>;
  }
  const { usage } = data;
  return (
    <div className="overview">
      <div className="overview-bar">
        <span className="muted small wrap">{checkedAt ? `Checked ${ago(checkedAt)}` : ""}{data.storagePath && <> · <code>{data.storagePath}</code></>}</span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={recount} disabled={loading}><Icon name="reload" size={15} />{loading ? "Counting…" : "Count again"}</button>
      </div>
      <Notice kind="error">{error}</Notice>
      {data.readOnly && <Notice kind="info">The database is read-only: apps can read, but every write is refused.{session.role === "admin" ? " You can turn this off under Maintenance." : ""}</Notice>}
      {!usage.exact && (
        <Notice kind="info">This database is large, so counting stopped after {usage.records.toLocaleString("en-US")} records. Sizes and counts of keys below are minimums. The files on disk are exact.</Notice>
      )}

      <div className="overview-grid">
        <DiskSpace report={data} />
        <FilesOnDisk report={data} />
      </div>
      <div className="overview-grid">
        <SizeBy title="Size by type" groups={Object.fromEntries(Object.entries(usage.types).map(([type, group]) => [typeLabel(type), group]))} exact={usage.exact} />
        <SizeBy title="Size by namespace" groups={usage.namespaces} exact={usage.exact} />
      </div>
      <LargestKeys report={data} />
      <div className="overview-grid">
        <section className="panel" aria-label="Time to expiry">
          <div className="panel-head"><h2>Time to expiry</h2></div>
          <Bars label="Records by time to expiry" rows={expiryRows(usage.expiry)} />
          <p className="muted small panel-note">{usage.exact ? "" : "Minimums. "}Each hash field and sorted-set member counts as one record, because each can expire on its own.</p>
        </section>
        <Health report={data} />
      </div>
      <Engine report={data} />
      {session.role === "admin" && <Maintenance report={data} onDone={recount} />}
    </div>
  );
}

function DiskSpace({ report }: { report: StorageReport }) {
  const state = diskState(report.disk, report.health);
  const { usage } = report;
  return (
    <section className="panel" aria-label="Space on this disk">
      <div className="panel-head"><h2>Space on this disk</h2>{state && <Status tone={state.tone}>{state.text}</Status>}</div>
      <p className="figure-line"><strong>{bytes(usage.disk.totalBytes)}</strong> <span className="muted">used by SSDiskDB</span></p>
      {state ? (
        <>
          <Meter value={state.ratio} tone={state.tone === "good" ? "normal" : state.tone} />
          <p className="meter-caption small">
            <span>{bytes(state.used)} of {bytes(state.total)} used by everything on this disk</span>
            <strong>{bytes(state.free)} free</strong>
          </p>
        </>
      ) : <p className="muted small">This system doesn't report how big the disk is.</p>}
      <p className="muted small panel-note">
        Keys and values add up to {usage.exact ? "" : "at least "}{bytes(usage.logicalBytes)} uncompressed, plus {usage.exact ? "" : "at least "}{bytes(usage.indexBytes)} of indexes.
        The size on disk differs: files are compressed, and deleted or replaced data stays in them until the next compaction.
      </p>
    </section>
  );
}

const FILE_KINDS: Array<{ key: "dataBytes" | "logBytes" | "configBytes" | "otherBytes"; label: string; about: string }> = [
  { key: "dataBytes", label: "Data files", about: "your keys and values, sorted and compressed" },
  { key: "logBytes", label: "Write log", about: "the newest writes, before they move to data files" },
  { key: "configBytes", label: "Settings", about: "accounts, allowed servers and schedules" },
  { key: "otherBytes", label: "Other files", about: "the engine's own bookkeeping" }
];

function FilesOnDisk({ report }: { report: StorageReport }) {
  const { disk } = report.usage;
  return (
    <section className="panel" aria-label="Files on disk">
      <div className="panel-head"><h2>Files on disk</h2><span className="muted small">size on disk</span></div>
      <Bars label="Files on disk by kind" format={bytes} rows={FILE_KINDS.map(({ key, label, about }) => ({ name: label, value: disk[key], detail: about }))} />
      <ul className="about-list muted small">
        {FILE_KINDS.map(({ key, label, about }) => <li key={key}><strong>{label}:</strong> {about}.</li>)}
      </ul>
    </section>
  );
}

function SizeBy({ title, groups, exact }: { title: string; groups: Record<string, UsageGroup>; exact: boolean }) {
  const keys = Object.values(groups).reduce((sum, group) => sum + group.keys, 0);
  return (
    <section className="panel" aria-label={title}>
      <div className="panel-head"><h2>{title}</h2><span className="muted small">keys and values, uncompressed</span></div>
      <RankedBars label={title} format={bytes} maxRows={9} empty="Nothing is stored yet."
        counts={Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.bytes]))} />
      {keys > 0 && <p className="muted small panel-note">{exact ? "" : "At least "}{plural(keys, "key")} in total.</p>}
    </section>
  );
}

function LargestKeys({ report }: { report: StorageReport }) {
  const { largest, exact } = report.usage;
  return (
    <section className="panel" aria-label="Largest keys">
      <div className="panel-head"><h2>Largest keys</h2><span className="muted small">keys and values, uncompressed</span></div>
      {largest.length === 0
        ? <EmptyState icon="storage" title="Nothing is stored yet">The biggest keys show up here once there is data.</EmptyState>
        : (
          <div className="table-wrap">
            <table aria-label="Largest keys">
              <thead><tr><th>Key</th><th>Type</th><th className="wide-only">Namespace</th><th className="number">Records</th><th className="number">Size</th></tr></thead>
              <tbody>
                {largest.map((item) => (
                  <tr key={`${item.namespace}/${item.type}/${item.key}`}>
                    <td className="mono wrap"><a href={`#/keys?${new URLSearchParams({ search: item.key, namespace: item.namespace })}`}>{item.key}</a></td>
                    <td><span className="badge">{typeLabel(item.type)}</span></td>
                    <td className="wide-only">{item.namespace}</td>
                    <td className="number">{compact(item.records)}</td>
                    <td className="number">{bytes(item.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {!exact && largest.length > 0 && <p className="muted small panel-note">Only counted keys are ranked, so a bigger one may exist.</p>}
    </section>
  );
}

function Check({ ok, name, off, children }: { ok: boolean; name: string; off?: boolean; children: ReactNode }) {
  return (
    <li>
      <Status tone={ok ? "good" : off ? "warning" : "critical"}>{name}: {ok ? "OK" : off ? "off" : "needs attention"}</Status>
      <span className="muted small">{children}</span>
    </li>
  );
}

function Health({ report }: { report: StorageReport }) {
  const { status, checks } = report.health;
  return (
    <section className="panel" aria-label="Health checks">
      <div className="panel-head">
        <h2>Health checks</h2>
        <Status tone={status === "ok" ? "good" : status === "degraded" ? "warning" : "critical"}>{status === "ok" ? "All good" : status === "degraded" ? "Working, with a problem" : "Not working"}</Status>
      </div>
      <ul className="checks">
        <Check ok={checks.storage.ok} name="Storage">
          {checks.storage.ok ? `A test read took ${(checks.storage.latencyMs ?? 0) < 1 ? "under 1" : Math.round(checks.storage.latencyMs!)} ms.` : checks.storage.error ?? "The test read failed."}
        </Check>
        <Check ok={checks.disk.ok} name="Free space">
          {checks.disk.freeBytes === undefined ? "This system doesn't report free space." : `${bytes(checks.disk.freeBytes)} free. The check fails below ${bytes(checks.disk.minFreeBytes)}.`}
        </Check>
        <Check ok={checks.ttl.ok} name="Expiry cleanup">{checks.ttl.ok ? "Expired keys are being removed." : "The cleanup of expired keys isn't running. They are still hidden from reads."}</Check>
        <Check ok={checks.writable.ok} name="Writing" off={report.readOnly}>{checks.writable.ok ? "Apps can write." : checks.writable.reason ?? "Writes are refused right now."}</Check>
      </ul>
    </section>
  );
}

function Engine({ report }: { report: StorageReport }) {
  const { cache, leveldb, durability, uptimeMs } = report;
  return (
    <div className="overview-grid">
      <section className="panel" aria-label="Cache">
        <div className="panel-head"><h2>Cache</h2><span className="muted small">{cache.enabled ? "on" : "off"}</span></div>
        {cache.enabled ? (
          <dl className="facts">
            <div><dt>Entries</dt><dd>{compact(cache.entries)} of {compact(cache.maxEntries)}</dd></div>
            <div><dt>Memory</dt><dd>about {bytes(cache.bytes)}{cache.maxBytes === null ? "" : ` of ${bytes(cache.maxBytes)}`}</dd></div>
            <div><dt>Pushed out to make room</dt><dd>{compact(cache.evictions)}</dd></div>
            <div><dt>Remembered misses</dt><dd>{compact(cache.negativeEntries)}</dd></div>
            <div><dt>Keeps</dt><dd>{cache.policy === "lfu" ? "most used (LFU)" : cache.policy === "lru" ? "most recent (LRU)" : cache.policy}</dd></div>
          </dl>
        ) : <EmptyState icon="storage" title="The cache is off">Every read goes to the storage engine. To keep hot keys in memory, restart the server with <code>--cache 10000</code>.</EmptyState>}
      </section>
      <section className="panel" aria-label="Storage engine">
        <div className="panel-head"><h2>Storage engine</h2><span className="muted small">LevelDB</span></div>
        <dl className="facts">
          <div><dt>Running for</dt><dd>{duration(uptimeMs)}</dd></div>
          <div><dt>Engine memory</dt><dd>{leveldb.approximateMemoryUsage === undefined ? "unknown" : `about ${bytes(leveldb.approximateMemoryUsage)}`}</dd></div>
          <div><dt>Files per level, newest first</dt><dd>{leveldb.filesPerLevel?.join(" · ") ?? "unknown"}</dd></div>
          <div><dt>After a write</dt><dd>{durability === "sync" ? "waits for the disk" : "doesn't wait for the disk"}</dd></div>
        </dl>
        <p className="muted small panel-note">{durability === "sync"
          ? "Sync durability: a confirmed write survives a power cut."
          : "Async durability: faster, but a power cut can lose the last moments of writes. Start the server with --durability sync to change that."}</p>
      </section>
    </div>
  );
}
