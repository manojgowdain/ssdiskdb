// The Queues, Streams and Locks pages (step 12.9). They run the engine's 1.0
// operations (queueNames, queueCounts, xinfoGroups, lockInfo, ...) through
// POST /api/operations, so they work for this server and for a remote one.
import { useEffect, useState } from "react";
import { api } from "../api";
import { EmptyState, Skeleton } from "../components/Feedback";
import { Notice } from "../components/Notice";
import { canWrite, errorText, useLoader, useSession } from "../session";
import { formatValue } from "../wire";

const REFRESH_MS = 5_000;
const JOB_STATES = ["waiting", "delayed", "active", "completed", "dead"] as const;
type JobState = (typeof JOB_STATES)[number];

const run = <T,>(method: string, ...args: unknown[]) => api.runOperation(method, args, true) as Promise<T>;

function useRefresh(reload: () => void) {
  useEffect(() => {
    const timer = window.setInterval(reload, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [reload]);
}

function when(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "medium" });
}

function inTime(ms: number): string {
  const left = Math.round((ms - Date.now()) / 1000);
  return left <= 0 ? "now" : left < 120 ? `in ${left} s` : `in ${Math.round(left / 60)} min`;
}

/** One action button whose error shows beside it. */
function useAction(after: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      after();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, act };
}

// ---------------------------------------------------------------- Queues

interface Counts { waiting: number; delayed: number; active: number; completed: number; dead: number; paused: boolean; repeats: number }
interface Job {
  id: string; data: unknown; state: JobState; priority: number; attempts: number; attemptsMade: number;
  createdAt: number; runAt: number; worker: string | null; leaseUntil: number | null; progress: unknown; result: unknown; error: string | null;
}

export function Queues() {
  const { session } = useSession();
  const writable = canWrite(session.role);
  const queues = useLoader(async () => {
    const names = await run<string[]>("queueNames");
    const counts = await Promise.all(names.map((name) => run<Counts>("queueCounts", name)));
    return names.map((name, i) => ({ name, counts: counts[i] }));
  }, []);
  useRefresh(queues.reload);
  const [selected, setSelected] = useState<string | null>(null);
  const current = queues.data?.find((q) => q.name === selected) ?? queues.data?.[0];

  if (queues.error) return <Notice kind="error">{queues.error}</Notice>;
  if (!queues.data) return <Skeleton label="Loading queues…" />;
  if (queues.data.length === 0) {
    return (
      <EmptyState icon="queues" title="No queues yet">
        Queues appear here once an application adds a job, for example <code>db.queue("emails").add({"{"} to {"}"})</code>.
      </EmptyState>
    );
  }
  return (
    <div className="modules">
      <section className="panel">
        <div className="panel-head"><h2>Queues</h2><span className="muted small">Refreshes every {REFRESH_MS / 1000} s</span></div>
        <div className="table-wrap">
          <table aria-label="Queues">
            <thead><tr><th>Queue</th>{JOB_STATES.map((s) => <th key={s} className="num">{s}</th>)}<th>State</th></tr></thead>
            <tbody>
              {queues.data.map(({ name, counts }) => (
                <tr key={name} aria-selected={current?.name === name} className={current?.name === name ? "selected" : undefined}>
                  <td><button type="button" className="link mono" onClick={() => setSelected(name)}>{name}</button></td>
                  {JOB_STATES.map((s) => <td key={s} className={s === "dead" && counts[s] > 0 ? "num warn" : "num"}>{counts[s]}</td>)}
                  <td>{counts.paused ? <span className="badge warn">paused</span> : <span className="badge">running</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {current && <QueueDetail key={current.name} name={current.name} paused={current.counts.paused} writable={writable} onChange={queues.reload} />}
    </div>
  );
}

function QueueDetail({ name, paused, writable, onChange }: { name: string; paused: boolean; writable: boolean; onChange: () => void }) {
  const [state, setState] = useState<JobState>("waiting");
  const jobs = useLoader(() => run<Job[]>("queueList", name, state, { start: 0, count: 50 }), [name, state]);
  useRefresh(jobs.reload);
  const action = useAction(() => { jobs.reload(); onChange(); });

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Jobs in <span className="mono">{name}</span></h2>
        {writable && (
          <div className="toolbar">
            <button type="button" className="ghost" disabled={action.busy} onClick={() => action.act(() => run(paused ? "queueResume" : "queuePause", name))}>
              {paused ? "Resume queue" : "Pause queue"}
            </button>
          </div>
        )}
      </div>
      <div className="tabs" role="group" aria-label="Job state">
        {JOB_STATES.map((s) => <button key={s} type="button" aria-pressed={state === s} onClick={() => setState(s)}>{s}</button>)}
      </div>
      <Notice kind="error">{action.error ?? jobs.error}</Notice>
      <div className="table-wrap modules-table">
        <table aria-label="Jobs">
          <thead><tr><th>ID</th><th>Data</th><th className="num">Attempts</th><th>{state === "dead" ? "Error" : state === "completed" ? "Result" : "Runs"}</th><th /></tr></thead>
          <tbody>
            {(jobs.data ?? []).map((job) => (
              <tr key={job.id}>
                <td className="mono nowrap">{job.id}</td>
                <td className="mono clip" title={formatValue(job.data)}>{formatValue(job.data)}</td>
                <td className="num">{job.attemptsMade} / {job.attempts}</td>
                <td className="small">
                  {state === "dead" ? job.error : state === "completed" ? <span className="mono">{formatValue(job.result)}</span>
                    : state === "active" ? `${job.worker ?? ""}, held until ${when(job.leaseUntil)}` : inTime(job.runAt)}
                </td>
                <td className="nowrap">
                  {writable && state === "dead" && <button type="button" className="ghost small" disabled={action.busy} onClick={() => action.act(() => run("queueRetry", name, job.id))}>Retry</button>}
                  {writable && state !== "active" && <button type="button" className="ghost small" disabled={action.busy} onClick={() => action.act(() => run("queueRemove", name, job.id))}>Remove</button>}
                </td>
              </tr>
            ))}
            {jobs.data && jobs.data.length === 0 && <tr><td colSpan={5} className="muted">No {state} jobs.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small panel-note">The oldest 50 jobs in each state. Completed and dead jobs are kept up to the queue's limits.</p>
    </section>
  );
}

// ---------------------------------------------------------------- Streams

interface Group { name: string; consumers: number; pending: number; lastDeliveredId: string; lag: number | null }
interface Entry { id: string; fields: Record<string, unknown> }

export function Streams() {
  const streams = useLoader(async () => {
    const names = await run<string[]>("streamNames");
    const details = await Promise.all(names.map(async (name) => ({
      name, length: await run<number>("xlen", name), groups: await run<Group[]>("xinfoGroups", name)
    })));
    return details;
  }, []);
  useRefresh(streams.reload);
  const [selected, setSelected] = useState<string | null>(null);
  const current = streams.data?.find((s) => s.name === selected) ?? streams.data?.[0];

  if (streams.error) return <Notice kind="error">{streams.error}</Notice>;
  if (!streams.data) return <Skeleton label="Loading streams…" />;
  if (streams.data.length === 0) {
    return (
      <EmptyState icon="streams" title="No streams yet">
        Streams appear here once an application publishes an event, for example <code>db.topic("orders").publish({"{"} id: 1 {"}"})</code>.
      </EmptyState>
    );
  }
  return (
    <div className="modules">
      <section className="panel">
        <div className="panel-head"><h2>Streams</h2><span className="muted small">Refreshes every {REFRESH_MS / 1000} s</span></div>
        <div className="table-wrap">
          <table aria-label="Streams">
            <thead><tr><th>Stream</th><th className="num">Entries</th><th className="num">Groups</th><th className="num">Pending</th><th className="num">Largest lag</th></tr></thead>
            <tbody>
              {streams.data.map(({ name, length, groups }) => (
                <tr key={name} className={current?.name === name ? "selected" : undefined}>
                  <td><button type="button" className="link mono" onClick={() => setSelected(name)}>{name}</button></td>
                  <td className="num">{length}</td>
                  <td className="num">{groups.length}</td>
                  <td className="num">{groups.reduce((sum, g) => sum + g.pending, 0)}</td>
                  <td className="num">{groups.length ? Math.max(...groups.map((g) => g.lag ?? 0)) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {current && <StreamDetail key={current.name} name={current.name} groups={current.groups} />}
    </div>
  );
}

function StreamDetail({ name, groups }: { name: string; groups: Group[] }) {
  const entries = useLoader(() => run<Entry[]>("xrevrange", name, "+", "-", 20), [name]);
  useRefresh(entries.reload);
  return (
    <div className="modules-pair">
      <section className="panel">
        <div className="panel-head"><h2>Consumer groups</h2></div>
        <div className="table-wrap">
          <table aria-label="Consumer groups">
            <thead><tr><th>Group</th><th className="num">Consumers</th><th className="num">Pending</th><th className="num">Lag</th><th>Last delivered</th></tr></thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.name}>
                  <td className="mono">{g.name}</td>
                  <td className="num">{g.consumers}</td>
                  <td className={g.pending > 0 ? "num warn" : "num"}>{g.pending}</td>
                  <td className="num">{g.lag ?? "—"}</td>
                  <td className="mono small">{g.lastDeliveredId}</td>
                </tr>
              ))}
              {groups.length === 0 && <tr><td colSpan={5} className="muted">No consumer groups read this stream.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>Latest entries</h2><span className="muted small">Newest 20</span></div>
        <Notice kind="error">{entries.error}</Notice>
        <div className="table-wrap modules-table">
          <table aria-label="Entries">
            <thead><tr><th>ID</th><th>Time</th><th>Fields</th></tr></thead>
            <tbody>
              {(entries.data ?? []).map((e) => (
                <tr key={e.id}>
                  <td className="mono nowrap">{e.id}</td>
                  <td className="muted nowrap small">{when(Number(e.id.split("-")[0]))}</td>
                  <td className="mono clip" title={formatValue(e.fields)}>{formatValue(e.fields)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Locks

interface Holder { owner: string; token: number; mode: string; acquiredAt: number; expiresAt: number }
interface LockRow { name: string; kind: "lock" | "election"; fence?: number; holders: Holder[] }

export function Locks() {
  const locks = useLoader(async () => {
    const names = await run<Array<{ name: string; kind: "lock" | "election" }>>("lockNames");
    return Promise.all(names.map(async ({ name, kind }): Promise<LockRow> => {
      if (kind === "lock") {
        const info = await run<{ fence: number; holders: Holder[] }>("lockInfo", name);
        return { name, kind, fence: info.fence, holders: info.holders };
      }
      const leader = await run<{ leader: string; token: number; expiresAt: number } | null>("leaderGet", name);
      return { name, kind, holders: leader ? [{ owner: leader.leader, token: leader.token, mode: "leader", acquiredAt: 0, expiresAt: leader.expiresAt }] : [] };
    }));
  }, []);
  useRefresh(locks.reload);

  if (locks.error) return <Notice kind="error">{locks.error}</Notice>;
  if (!locks.data) return <Skeleton label="Loading locks…" />;
  if (locks.data.length === 0) {
    return (
      <EmptyState icon="locks" title="No locks yet">
        Locks and leader elections appear here once an application takes one, for example <code>db.withLock("invoice-42", fn)</code>.
      </EmptyState>
    );
  }
  return (
    <section className="panel">
      <div className="panel-head"><h2>Locks and leader elections</h2><span className="muted small">Refreshes every {REFRESH_MS / 1000} s</span></div>
      <div className="table-wrap">
        <table aria-label="Locks">
          <thead><tr><th>Name</th><th>Kind</th><th>Held by</th><th className="num">Token</th><th>Expires</th></tr></thead>
          <tbody>
            {locks.data.map((lock) => (
              <tr key={`${lock.kind}:${lock.name}`}>
                <td className="mono">{lock.name}</td>
                <td><span className="badge">{lock.kind}</span></td>
                <td>{lock.holders.length === 0 ? <span className="muted">free</span> : lock.holders.map((h) => (
                  <div key={`${h.owner}:${h.token}`}><span className="mono">{h.owner}</span>{h.mode === "read" && <span className="muted small"> (shared)</span>}</div>
                ))}</td>
                <td className="num">{lock.holders.map((h) => <div key={h.token}>{h.token}</div>)}{lock.holders.length === 0 && (lock.fence ?? "—")}</td>
                <td className="small">{lock.holders.map((h) => <div key={h.token}>{inTime(h.expiresAt)}</div>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small panel-note">The token is the fencing token: each new holder gets a higher one, so storage can refuse writes from an older holder.</p>
    </section>
  );
}
