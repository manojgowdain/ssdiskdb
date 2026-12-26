import { useEffect, useState, type FormEvent } from "react";
import { api, type AuditEntry } from "../api";
import { EmptyState } from "../components/Feedback";
import { Notice } from "../components/Notice";
import { errorText } from "../session";

const ACTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "Everything" },
  { value: "request.", label: "Changes" },
  { value: "/api/login", label: "Sign-ins" },
  { value: "logout", label: "Sign-outs" },
  { value: "remote.login", label: "Remote connections" },
  { value: "import.", label: "Imports" }
];

/** Plain words for what an entry records. */
export function describeAction(entry: Pick<AuditEntry, "action" | "target"> & { detail?: string }): string {
  const { action, target, detail } = entry;
  if (action === "/api/login" || action === "/api/setup") return action === "/api/setup" ? "Set up the dashboard" : "Signed in";
  if (action === "logout") return "Signed out";
  if (action === "remote.login") return "Connected to a remote server";
  if (action.startsWith("import.")) return `Imported settings (${action.slice("import.".length)})`;
  if (action === "request.POST" && target === "/api/operations") return detail ? `Ran ${detail}` : "Ran an operation";
  if (action.startsWith("request.")) {
    const verb = { POST: "Changed", PUT: "Changed", DELETE: "Removed" }[action.slice("request.".length)] ?? action.slice("request.".length);
    return `${verb} ${target.replace(/^\/api\//, "")}`;
  }
  return action;
}

export function Audit() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [filter, setFilter] = useState({ actor: "", action: "" });
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async (before?: number) => {
    setBusy(true);
    setFailure(null);
    try {
      const page = await api.audit({ ...filter, before });
      setEntries((shown) => (before && shown ? [...shown, ...page.entries] : page.entries));
      setNext(page.next);
    } catch (problem) {
      setFailure(errorText(problem));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(); }, [filter]);

  const apply = (event: FormEvent) => {
    event.preventDefault();
    setFilter({ actor: actor.trim(), action });
  };

  return (
    <section className="stack">
      <p className="muted">Every change made through this dashboard is written here before it runs, with sign-ins and sign-outs. Applications that change data with their own API key are not listed.</p>
      <form className="toolbar" onSubmit={apply}>
        <label>Account<input aria-label="Account" value={actor} onChange={(event) => setActor(event.target.value)} placeholder="any" autoComplete="off" /></label>
        <label>Show
          <select aria-label="Show" value={action} onChange={(event) => setAction(event.target.value)}>
            {ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
        </label>
        <button type="submit">Filter</button>
        <button type="button" className="ghost" onClick={() => void load()} disabled={busy}>Refresh</button>
      </form>
      <Notice kind="error">{failure}</Notice>
      <div className="table-wrap">
        <table>
          <thead><tr><th>When</th><th>Account</th><th>What</th><th>From</th></tr></thead>
          <tbody>
            {(entries ?? []).map((entry) => (
              <tr key={entry.id}>
                <td className="muted">{new Date(entry.at).toLocaleString()}</td>
                <td>{entry.actor} <span className={`badge role-${entry.role}`}>{entry.role}</span></td>
                <td title={`${entry.action} ${entry.target}`.trim()}>{describeAction(entry)}{entry.detail && !entry.action.startsWith("request.") && <div className="muted">{entry.detail}</div>}</td>
                <td className="muted">{entry.remoteAddr || "—"}</td>
              </tr>
            ))}
            {entries && entries.length === 0 && <tr><td colSpan={4}><EmptyState icon="audit" title="Nothing recorded">Nothing matches this filter yet.</EmptyState></td></tr>}
          </tbody>
        </table>
      </div>
      {next !== null && <button type="button" className="ghost" onClick={() => void load(next)} disabled={busy}>Show older</button>}
    </section>
  );
}
