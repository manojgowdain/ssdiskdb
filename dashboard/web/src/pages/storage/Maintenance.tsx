import { useState, type ReactNode } from "react";
import { api, type IntegrityReport, type StorageReport } from "../../api";
import { Status } from "../../components/Figures";
import { ConfirmDialog } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { plural } from "../../keys";
import { errorText } from "../../session";

type Task = "compact" | "check" | "repair" | "readonly" | "clear-cache";

/** Index rows a repair can fix. Damaged records can't be rebuilt. */
function repairable(report: IntegrityReport): number {
  return report.staleTtlRows + report.missingTtlRows + report.orphanIndexRows + report.missingIndexRows;
}

export function Maintenance({ report, onDone }: { report: StorageReport; onDone: () => void }) {
  const [confirming, setConfirming] = useState<Task | null>(null);
  const [running, setRunning] = useState<Task | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityReport | null>(null);

  const tasks: Record<Task, () => Promise<string | null>> = {
    compact: async () => { await api.maintenance({ action: "compact" }); return "Compaction finished. The sizes above are being counted again."; },
    check: async () => { setIntegrity(await api.maintenance<IntegrityReport>({ action: "check" })); return null; },
    repair: async () => { setIntegrity(await api.maintenance<IntegrityReport>({ action: "check", repair: true })); return null; },
    readonly: async () => {
      await api.maintenance({ action: "readonly", readOnly: !report.readOnly });
      return report.readOnly ? "Writes are allowed again." : "The database is now read-only.";
    },
    "clear-cache": async () => `Removed ${plural((await api.maintenance<number | null>({ action: "clear-cache" })) ?? 0, "entry", "entries")} from the cache. No stored data was touched.`
  };

  const run = async (task: Task) => {
    setRunning(task);
    setMessage(null);
    setError(null);
    try {
      setMessage(await tasks[task]());
      onDone();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setRunning(null);
    }
  };

  const button = (task: Task, label: string, ask: boolean) => (
    <button type="button" className="ghost" disabled={running !== null} onClick={() => (ask ? setConfirming(task) : void run(task))}>{running === task ? "Working…" : label}</button>
  );

  return (
    <section className="panel" aria-label="Maintenance">
      <div className="panel-head"><h2>Maintenance</h2></div>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{error}</Notice>
      <ul className="tasks">
        <Row title="Compact the files" about="Rewrites the data files without deleted and replaced data, to give space back to the disk. Reads and writes keep working, but may be slower meanwhile.">
          {button("compact", "Compact", true)}
        </Row>
        <Row title="Check for damage" about="Reads every record and its indexes, and changes nothing. On a large database this takes a while.">
          {button("check", "Run check", false)}
        </Row>
        {integrity && <IntegrityResult report={integrity}>{repairable(integrity) > 0 && integrity.repaired === 0 && button("repair", "Repair indexes", true)}</IntegrityResult>}
        <Row title={report.readOnly ? "Allow writes again" : "Make it read-only"} about={report.readOnly
          ? "Apps are only allowed to read at the moment."
          : "Refuses every write from every app until you turn it off or restart the server. Useful while you move or inspect data."}>
          {button("readonly", report.readOnly ? "Allow writes" : "Make read-only", !report.readOnly)}
        </Row>
        {report.cache.enabled && (
          <Row title="Empty the cache" about="Forgets what is held in memory. Nothing stored is lost; the next reads come from disk and are slower until the cache fills up again.">
            {button("clear-cache", "Empty cache", false)}
          </Row>
        )}
      </ul>
      {confirming && (
        <ConfirmDialog
          title={confirming === "compact" ? "Compact the files now?" : confirming === "repair" ? "Repair the indexes?" : "Make the database read-only?"}
          message={confirming === "compact" ? <p>This uses the disk heavily until it finishes, and needs some free space for the new files. On a busy server, pick a quiet moment.</p>
            : confirming === "repair" ? <p>This rebuilds the expiry and sorted-set indexes from the records. Your keys and values are not changed.</p>
              : <p>Every app gets an error when it tries to write, starting now. Reads keep working.</p>}
          confirmLabel={confirming === "compact" ? "Compact now" : confirming === "repair" ? "Repair" : "Make read-only"}
          danger={confirming === "readonly"}
          onClose={() => setConfirming(null)}
          onConfirm={() => { void run(confirming); }}
        />
      )}
    </section>
  );
}

function Row({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  return (
    <li>
      <div><strong>{title}</strong><p className="muted small">{about}</p></div>
      {children}
    </li>
  );
}

function IntegrityResult({ report, children }: { report: IntegrityReport; children?: ReactNode }) {
  const indexes = repairable(report);
  const facts: Array<[string, number]> = [
    ["Records read", report.records],
    ["Damaged records", report.corruptCount],
    ["Expiry index rows missing or out of date", report.missingTtlRows + report.staleTtlRows],
    ["Sorted-set index rows missing or left over", report.missingIndexRows + report.orphanIndexRows],
    ["Keys of an unknown kind", report.unknownKeys],
    ["Expired, waiting for cleanup (normal)", report.expiredPending]
  ];
  return (
    <li className="integrity" aria-label="Check result">
      <div>
        <Status tone={report.ok ? "good" : "critical"}>
          {report.repaired > 0 ? `Repaired ${plural(report.repaired, "index row")}.`
            : report.ok ? `No damage found in ${plural(report.records, "record")}.` : "The check found problems."}
        </Status>
        <dl className="facts">{facts.map(([name, count]) => <div key={name}><dt>{name}</dt><dd>{count.toLocaleString("en-US")}</dd></div>)}</dl>
        {report.engineError && <Notice kind="error">The storage engine reported: {report.engineError}</Notice>}
        {report.corruptCount > 0 && (
          <p className="small">Damaged records can't be repaired. Restore them from a backup, or delete them. For example: {report.corrupt.slice(0, 5).map((key) => <code key={key} className="wrap">{key} </code>)}</p>
        )}
        {indexes > 0 && report.repaired === 0 && <p className="muted small">A repair rebuilds the indexes. It doesn't change your data.</p>}
      </div>
      {children}
    </li>
  );
}
