import { useEffect, useState, type FormEvent } from "react";
import { api, type KeyEntry, type KeyQuery, type NewKey } from "../api";
import { ConfirmDialog, Modal } from "../components/Modal";
import { Notice } from "../components/Notice";
import { canWrite, errorText, useLoader, useSession } from "../session";
import { formatValue } from "../wire";

export const KEY_TYPES = ["string", "hash", "zset", "list", "set", "exact-set", "geospatial", "stream", "json"] as const;
function preview(value: unknown): string {
  const text = formatValue(value).replace(/\s+/g, " ");
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export function Keys() {
  const { session } = useSession();
  const writable = canWrite(session.role);
  const [query, setQuery] = useState<KeyQuery>({});
  const [draft, setDraft] = useState<KeyQuery>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [viewing, setViewing] = useState<KeyEntry | null>(null);
  const [deleting, setDeleting] = useState<KeyEntry | null>(null);
  const [adding, setAdding] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const { data, error, loading, reload } = useLoader(
    () => api.keys({ ...query, page, limit: pageSize }),
    [query, page, pageSize]
  );

  // A delete or flush can empty the page being shown: step back to the last page that has keys.
  useEffect(() => {
    if (data && data.entries.length === 0 && page > 1) setPage(Math.max(1, Math.ceil((data.total ?? 0) / pageSize)));
  }, [data, page, pageSize]);

  const search = (event: FormEvent) => {
    event.preventDefault();
    setQuery({ ...draft });
    setPage(1);
  };

  const rows = data?.entries ?? [];
  return (
    <section className="stack">
      <form className="toolbar" onSubmit={search} role="search">
        <input aria-label="Search keys" placeholder="Search keys" value={draft.search ?? ""} onChange={(event) => setDraft({ ...draft, search: event.target.value })} />
        <select aria-label="Type" value={draft.type ?? ""} onChange={(event) => setDraft({ ...draft, type: event.target.value || undefined })}>
          <option value="">All types</option>
          {KEY_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
        </select>
        {!session.remote && (
          <input aria-label="Namespace" placeholder="Namespace (server ID)" value={draft.namespace ?? ""} onChange={(event) => setDraft({ ...draft, namespace: event.target.value || undefined })} />
        )}
        <button type="submit">Search</button>
        <button type="button" className="ghost" onClick={reload} disabled={loading} title="Load this page again">
          <span aria-hidden="true">↻ </span>Reload
        </button>
        <span className="spacer" />
        {writable && <button type="button" onClick={() => setAdding(true)}>Add key</button>}
        {session.role === "admin" && <button type="button" className="danger ghost" onClick={() => setFlushing(true)}>Flush…</button>}
      </form>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{error}</Notice>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Type</th><th>Namespace</th><th>Key</th><th>Value</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {rows.map((entry) => (
              <tr key={entry.rawKey}>
                <td><span className={`badge type-${entry.type}`}>{entry.type}</span></td>
                <td>{entry.server}</td>
                <td className="mono">{entry.name ? <><span className="muted">{entry.name} › </span>{entry.key}</> : entry.key}</td>
                <td className="mono muted">{preview(entry.value)}</td>
                <td className="actions">
                  <button type="button" className="ghost" onClick={() => setViewing(entry)}>View</button>
                  {writable && (
                    <button type="button" className="ghost danger" onClick={() => setDeleting(entry)} aria-label={`Delete ${entry.fullName}`}>Delete</button>
                  )}
                </td>
              </tr>
            ))}
            {!loading && rows.length === 0 && <tr><td colSpan={5} className="muted">No keys match.</td></tr>}
          </tbody>
        </table>
      </div>
      {data && rows.length > 0 && (
        <Pager
          page={page}
          pageSize={pageSize}
          shown={rows.length}
          total={data.total ?? rows.length}
          exact={data.exact ?? true}
          onPage={setPage}
          onPageSize={(size) => { setPageSize(size); setPage(1); }}
        />
      )}

      {viewing && (
        <Modal title={viewing.fullName} onClose={() => setViewing(null)}>
          <p className="muted small">Type <strong>{viewing.type}</strong> · namespace <strong>{viewing.server}</strong> · stored as <code>{viewing.rawKey}</code></p>
          <pre className="value">{formatValue(viewing.value)}</pre>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete key"
          message={deleting.name
            ? <p>Delete {deleting.type === "zset" ? "member" : "field"} <code>{deleting.key}</code> of {deleting.type} <code>{deleting.name}</code>? The rest of it is kept. This cannot be undone.</p>
            : <p>Delete the {deleting.type} <code>{deleting.fullName}</code>? This cannot be undone.</p>}
          confirmLabel="Delete"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api.deleteKey(deleting.rawKey);
            setMessage(`Deleted ${deleting.fullName}.`);
            reload();
          }}
        />
      )}
      {flushing && (
        <ConfirmDialog
          title="Flush database"
          message={<p>Delete <strong>every key</strong> in {session.remote ? "this namespace" : "this database"}. Accounts and allowed servers are kept. This cannot be undone.</p>}
          confirmLabel="Flush"
          danger
          typeToConfirm="flush"
          onClose={() => setFlushing(false)}
          onConfirm={async () => {
            await api.flush();
            setMessage("Database flushed.");
            reload();
          }}
        />
      )}
      {adding && <AddKey onClose={() => setAdding(false)} onSaved={(label) => { setMessage(`Saved ${label}.`); reload(); }} />}
    </section>
  );
}

/**
 * The page numbers to show around `current`: always the first and the last
 * known page and the current page's neighbours, with "…" for each gap. When
 * the total is a lower bound (`exact` false) a trailing "…" says there is more.
 */
export function pageNumbers(current: number, last: number, exact: boolean): Array<number | "…"> {
  const wanted = new Set([1, last, current - 1, current, current + 1].filter((n) => n >= 1 && n <= last));
  const sorted = [...wanted].sort((a, b) => a - b);
  const items: Array<number | "…"> = [];
  sorted.forEach((n, index) => {
    if (index > 0 && n - sorted[index - 1] > 1) items.push("…");
    items.push(n);
  });
  if (!exact) items.push("…");
  return items;
}

const PAGE_SIZES = [25, 50, 100, 200];

function Pager({ page, pageSize, shown, total, exact, onPage, onPageSize }: {
  page: number;
  pageSize: number;
  shown: number;
  total: number;
  exact: boolean;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const last = Math.max(page, Math.ceil(total / pageSize));
  const from = (page - 1) * pageSize + 1;
  const hasNext = exact ? page < last : true;
  return (
    <div className="pager">
      <span className="muted small">Showing {from}–{from + shown - 1} of {total.toLocaleString("en-US")}{exact ? "" : "+"} keys</span>
      <nav aria-label="Pages" className="pager-pages">
        <button type="button" className="ghost" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
        {pageNumbers(page, last, exact).map((item, index) => item === "…"
          ? <span key={`gap-${index}`} className="muted" aria-hidden="true">…</span>
          : (
            <button
              key={item}
              type="button"
              className={item === page ? "page current" : "page ghost"}
              aria-label={`Page ${item}`}
              aria-current={item === page ? "page" : undefined}
              onClick={() => onPage(item)}
            >{item}</button>
          ))}
        <button type="button" className="ghost" aria-label="Next page" disabled={!hasNext} onClick={() => onPage(page + 1)}>›</button>
      </nav>
      <label className="muted small pager-size">Rows per page
        <select value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))}>
          {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
    </div>
  );
}

/** Values are stored as JSON when they parse as JSON, otherwise as text. */
export function parseValue(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

function AddKey({ onClose, onSaved }: { onClose: () => void; onSaved: (label: string) => void }) {
  const [type, setType] = useState<NewKey["type"]>("string");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let entry: NewKey;
    if (type === "string") entry = { type, key, value: parseValue(value) };
    else if (type === "hash") entry = { type, name, key, value: parseValue(value) };
    else {
      const score = Number(value);
      if (value.trim() === "" || !Number.isFinite(score)) return setError("The score must be a number.");
      entry = { type, name, key, score };
    }
    try {
      await api.saveKey(entry);
      onSaved(type === "string" ? key : `${name} › ${key}`);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  return (
    <Modal title="Add key" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label>Type
          <select value={type} onChange={(event) => setType(event.target.value as NewKey["type"])}>
            <option value="string">string</option>
            <option value="hash">hash field</option>
            <option value="zset">sorted-set member</option>
          </select>
        </label>
        {type !== "string" && <label>{type === "hash" ? "Hash name" : "Sorted set name"}<input value={name} onChange={(event) => setName(event.target.value)} required /></label>}
        <label>{type === "string" ? "Key" : type === "hash" ? "Field" : "Member"}<input value={key} onChange={(event) => setKey(event.target.value)} required /></label>
        <label>{type === "zset" ? "Score" : "Value (JSON or text)"}
          {type === "zset"
            ? <input value={value} onChange={(event) => setValue(event.target.value)} inputMode="decimal" required />
            : <textarea value={value} onChange={(event) => setValue(event.target.value)} rows={5} />}
        </label>
        <Notice kind="error">{error}</Notice>
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit">Save</button>
        </div>
      </form>
    </Modal>
  );
}
