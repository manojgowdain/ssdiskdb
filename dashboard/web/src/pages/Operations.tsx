import { useMemo, useState } from "react";
import { api, type Operation } from "../api";
import { EmptyState } from "../components/Feedback";
import { ConfirmDialog } from "../components/Modal";
import { Notice } from "../components/Notice";
import { errorText, useLoader, useSession } from "../session";
import { formatValue } from "../wire";

/** Why the signed-in user cannot run an operation, or null when they can. */
export function blockedReason(operation: Operation, role?: string): string | null {
  if (operation.adminOnly && role !== "admin") return "Only the admin account can run this operation.";
  if (!operation.readOnly && role === "junior") return "Read-only accounts can only run read operations.";
  return null;
}

export function Operations() {
  const { session } = useSession();
  const { data: operations, error } = useLoader(() => api.operations(), []);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Operation | null>(null);
  const [argsText, setArgsText] = useState("[]");
  const [result, setResult] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const groups = useMemo(() => {
    const byCategory = new Map<string, Operation[]>();
    for (const operation of operations ?? []) {
      if (filter && !operation.name.toLowerCase().includes(filter.toLowerCase())) continue;
      byCategory.set(operation.category, [...(byCategory.get(operation.category) ?? []), operation]);
    }
    return [...byCategory.entries()];
  }, [operations, filter]);

  const choose = (operation: Operation) => {
    setSelected(operation);
    setArgsText(JSON.stringify(operation.exampleArgs));
    setResult(null);
    setRunError(null);
  };

  const parseArgs = (): unknown[] | null => {
    try {
      const parsed = JSON.parse(argsText);
      if (Array.isArray(parsed)) return parsed;
    } catch { /* reported below */ }
    setRunError("Arguments must be a JSON array, for example [\"user:1\"].");
    return null;
  };

  const run = async (confirmed: boolean) => {
    if (!selected) return;
    const args = parseArgs();
    if (!args) return;
    setBusy(true);
    setRunError(null);
    try {
      setResult(formatValue(await api.runOperation(selected.name, args, confirmed)));
    } catch (failure) {
      setRunError(errorText(failure));
      throw failure;
    } finally {
      setBusy(false);
    }
  };

  const blocked = selected ? blockedReason(selected, session.role) : null;
  if (error) return <Notice kind="error">{error}</Notice>;
  return (
    <section className="split">
      <aside className="op-list" aria-label="Operations">
        <input aria-label="Filter operations" placeholder="Filter" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {groups.map(([category, items]) => (
          <div key={category}>
            <h3>{category}</h3>
            {items.map((operation) => (
              <button type="button" key={operation.name} className={selected?.name === operation.name ? "op active" : "op"} onClick={() => choose(operation)}>
                {operation.name}{!operation.readOnly && <span className="dot" title="Changes data" />}
              </button>
            ))}
          </div>
        ))}
      </aside>
      <div className="stack">
        {!selected && <div className="panel"><EmptyState icon="operations" title="Choose an operation">Pick one from the list to run it against {session.remote ? "this namespace" : "the database"}. A dot marks the ones that change data.</EmptyState></div>}
        {selected && (
          <>
            <h2 className="mono">{selected.name}</h2>
            <div className="badges">
              <span className="badge">{selected.readOnly ? "read" : "write"}</span>
              {selected.requiresConfirmation && <span className="badge warn">needs confirmation</span>}
              {selected.adminOnly && <span className="badge">admin</span>}
            </div>
            <label>Arguments (JSON array)
              <textarea className="mono" rows={4} value={argsText} onChange={(event) => setArgsText(event.target.value)} spellCheck={false} />
            </label>
            <Notice kind="info">{blocked}</Notice>
            <div>
              <button type="button" disabled={Boolean(blocked) || busy} onClick={() => {
                if (selected.requiresConfirmation) { if (parseArgs()) setConfirming(true); }
                else void run(false).catch(() => undefined);
              }}>{busy ? "Running…" : "Run"}</button>
            </div>
            <Notice kind="error">{runError}</Notice>
            {result !== null && <pre className="value" aria-label="Result">{result}</pre>}
          </>
        )}
      </div>
      {confirming && selected && (
        <ConfirmDialog
          title={`Run ${selected.name}`}
          message={<p><code>{selected.name}</code> removes data. Run it with <code>{argsText}</code>?</p>}
          confirmLabel={`Run ${selected.name}`}
          danger
          onClose={() => setConfirming(false)}
          onConfirm={() => run(true)}
        />
      )}
    </section>
  );
}
