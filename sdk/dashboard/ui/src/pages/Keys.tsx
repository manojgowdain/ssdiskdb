import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, type KeyEntry, type KeyQuery } from "../api";
import { CopyButton, EmptyState, Skeleton } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { Notice } from "../components/Notice";
import { Pager } from "../components/Pager";
import { isRateLimitValue, KEY_TYPES, logicalName, plural, rateLimitSummary, runBulk, typeLabel, type BulkResult } from "../keys";
import { usePreferences } from "../preferences";
import { canWrite, errorText, useLoader, useSession } from "../session";
import { countdown, dateTime, MINUTE, useNow } from "../time";
import { formatValue } from "../wire";
import { AddKey } from "./keys/AddKey";
import { BulkDelete, BulkExpiry, DeleteKey, FlushDialog } from "./keys/Dialogs";
import { TtlDialog, ttlOutcome } from "./keys/TtlDialog";
import { ViewKey } from "./keys/ViewKey";

function preview(value: unknown): string {
  const text = formatValue(value).replace(/\s+/g, " ");
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

/** Other pages link here with a filter, as in #/keys?search=user. */
function queryFromHash(): KeyQuery {
  const params = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  return { search: params.get("search") ?? undefined, type: params.get("type") ?? undefined, namespace: params.get("namespace") ?? undefined };
}

type Dialog =
  | { kind: "view" | "delete" | "ttl"; entry: KeyEntry }
  | { kind: "add" | "flush" | "bulk-delete" | "bulk-ttl" };

export function Keys() {
  const { session } = useSession();
  const { preferences } = usePreferences();
  const writable = canWrite(session.role);
  const [query, setQuery] = useState<KeyQuery>(queryFromHash);
  const [draft, setDraft] = useState<KeyQuery>(query);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(preferences.pageSize);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<ReactNode>(null);
  const [failure, setFailure] = useState<ReactNode>(null);

  const { data, error, loading, reload } = useLoader(
    () => api.keys({ ...query, page, limit: pageSize }),
    [query, page, pageSize]
  );

  // A delete or flush can empty the page being shown: step back to the last page that has keys.
  useEffect(() => {
    if (data && data.entries.length === 0 && page > 1) setPage(Math.max(1, Math.ceil((data.total ?? 0) / pageSize)));
  }, [data, page, pageSize]);
  // Only rows on screen can be selected, so nobody changes keys they can't see.
  useEffect(() => setSelected(new Set()), [query, page, pageSize]);

  const rows = data?.entries ?? [];
  const chosen = rows.filter((entry) => selected.has(entry.rawKey));
  const filtered = Boolean(query.search || query.type || query.namespace);
  // A remote connection may leave expiry times out; "never" would then be a guess.
  const known = !session.remote || rows.some((entry) => entry.expiresAt);

  const search = (event: FormEvent) => {
    event.preventDefault();
    setQuery({ ...draft });
    setPage(1);
  };
  const clear = () => { setDraft({}); setQuery({}); setPage(1); };
  const close = () => setDialog(null);
  const succeeded = (text: ReactNode) => { setMessage(text); setFailure(null); reload(); };
  const toggle = (rawKey: string) => setSelected((current) => {
    const next = new Set(current);
    if (!next.delete(rawKey)) next.add(rawKey);
    return next;
  });

  /** Says what worked and what didn't, and leaves only the failures selected for another try. */
  const report = (done: string, result: BulkResult<KeyEntry>, failedRows: KeyEntry[], verb: string) => {
    setMessage(result.done.length > 0 ? done : null);
    setSelected(new Set(failedRows.map((entry) => entry.rawKey)));
    setFailure(result.failed.length === 0 ? null : <BulkFailure result={result} verb={verb} />);
    reload();
  };

  const deleteChosen = async () => {
    const result = await runBulk(chosen, (entry) => api.deleteKey(entry.rawKey));
    report(`Deleted ${result.done.length} of ${plural(chosen.length, "row")}.`, result, result.failed.map(({ item }) => item), "deleted");
  };

  // An expiry covers the whole key, so several fields of one hash need one request.
  const wholeKeys = [...new Map(chosen.map((entry) => [logicalName(entry.rawKey), entry])).values()];
  const expireChosen = async (ttl: number | null) => {
    const result = await runBulk(wholeKeys, (entry) => api.setTtl(entry.rawKey, ttl));
    const failedNames = new Set(result.failed.map(({ item }) => logicalName(item.rawKey)));
    report(
      `Changed ${result.done.length} of ${plural(wholeKeys.length, "key")}. Each one now ${ttlOutcome(ttl)}.`,
      result,
      chosen.filter((entry) => failedNames.has(logicalName(entry.rawKey))),
      "changed"
    );
  };

  return (
    <section className="stack">
      <form className="toolbar" onSubmit={search} role="search">
        <input type="search" aria-label="Search keys" placeholder="Search keys" value={draft.search ?? ""} onChange={(event) => setDraft({ ...draft, search: event.target.value })} />
        <select aria-label="Type" value={draft.type ?? ""} onChange={(event) => setDraft({ ...draft, type: event.target.value || undefined })}>
          <option value="">All types</option>
          {KEY_TYPES.map((type) => <option key={type} value={type}>{typeLabel(type)}</option>)}
        </select>
        {!session.remote && (
          <input aria-label="Namespace" placeholder="Namespace (server ID)" value={draft.namespace ?? ""} onChange={(event) => setDraft({ ...draft, namespace: event.target.value || undefined })} />
        )}
        <button type="submit">Search</button>
        {filtered && <button type="button" className="ghost" onClick={clear}>Clear filters</button>}
        <button type="button" className="ghost" onClick={reload} disabled={loading} title="Load this page again"><Icon name="reload" size={15} />Reload</button>
        <span className="spacer" />
        {writable && <button type="button" onClick={() => setDialog({ kind: "add" })}>Add key</button>}
        {session.role === "admin" && <button type="button" className="danger ghost" onClick={() => setDialog({ kind: "flush" })}>Flush…</button>}
      </form>
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{failure}</Notice>
      <Notice kind="error">{error}</Notice>

      {chosen.length > 0 && (
        <div className="selection" role="group" aria-label="Selected keys">
          <strong>{chosen.length} selected</strong>
          <button type="button" className="ghost" onClick={() => setDialog({ kind: "bulk-ttl" })}>Set expiry</button>
          <button type="button" className="ghost danger" onClick={() => setDialog({ kind: "bulk-delete" })}>Delete selected</button>
          <button type="button" className="ghost" onClick={() => setSelected(new Set())}>Clear selection</button>
        </div>
      )}

      {!data && loading && <div className="panel"><Skeleton lines={8} label="Loading keys…" /></div>}
      {data && rows.length === 0 && !loading && (
        <div className="panel">
          {filtered
            ? <EmptyState icon="keys" title="No keys match">Try a shorter search, or <button type="button" className="link" onClick={clear}>clear the filters</button>.</EmptyState>
            : <EmptyState icon="keys" title="No keys yet">{writable ? <>Use “Add key” above to store one, or <a href="#/connect">connect an app</a>.</> : "Keys show up here as soon as an application stores some."}</EmptyState>}
        </div>
      )}
      {rows.length > 0 && (
        <div className="table-wrap" aria-busy={loading}>
          <table className="keys-table" aria-label="Keys">
            <thead>
              <tr>
                {writable && (
                  <th className="check">
                    <input type="checkbox" aria-label="Select every key on this page" checked={chosen.length === rows.length}
                      ref={(box) => { if (box) box.indeterminate = chosen.length > 0 && chosen.length < rows.length; }}
                      onChange={() => setSelected(chosen.length === rows.length ? new Set() : new Set(rows.map((entry) => entry.rawKey)))} />
                  </th>
                )}
                <th>Type</th><th className="wide-only">Namespace</th><th>Key</th><th className="wide-only">Value</th><th>Expires</th><th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => (
                <tr key={entry.rawKey} className={selected.has(entry.rawKey) ? "selected" : undefined}>
                  {writable && <td className="check"><input type="checkbox" aria-label={`Select ${entry.fullName}`} checked={selected.has(entry.rawKey)} onChange={() => toggle(entry.rawKey)} /></td>}
                  <td><span className="badge">{typeLabel(entry.type)}</span></td>
                  <td className="wide-only">{entry.server}</td>
                  <td className="mono wrap">{entry.name ? <><span className="muted">{entry.name} › </span>{entry.key}</> : entry.key}</td>
                  <td className="mono muted wide-only preview">{entry.type === "ratelimit" && isRateLimitValue(entry.value) ? <RateLimitLeft value={entry.value} /> : preview(entry.value)}</td>
                  <td className="nowrap"><Expires entry={entry} known={known} onChange={writable ? () => setDialog({ kind: "ttl", entry }) : undefined} /></td>
                  <td className="actions">
                    <button type="button" className="ghost small-button" aria-label={`View ${entry.fullName}`} onClick={() => setDialog({ kind: "view", entry })}>View</button>
                    <CopyButton text={logicalName(entry.rawKey)} label="Copy key" name={`Copy key ${entry.fullName}`} compact />
                    {writable && <button type="button" className="ghost danger small-button" onClick={() => setDialog({ kind: "delete", entry })} aria-label={`Delete ${entry.fullName}`}>Delete</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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

      {dialog?.kind === "view" && (
        <ViewKey entry={dialog.entry} writable={writable} known={known} onSaved={succeeded} onClose={close} onChangeExpiry={() => setDialog({ kind: "ttl", entry: dialog.entry })} />
      )}
      {dialog?.kind === "ttl" && <TtlDialog entry={dialog.entry} known={known} onSaved={succeeded} onClose={close} />}
      {dialog?.kind === "delete" && <DeleteKey entry={dialog.entry} onDeleted={succeeded} onClose={close} />}
      {dialog?.kind === "add" && <AddKey onSaved={succeeded} onClose={close} />}
      {dialog?.kind === "flush" && <FlushDialog remote={Boolean(session.remote)} onFlushed={succeeded} onClose={close} />}
      {dialog?.kind === "bulk-ttl" && <BulkExpiry entries={chosen} keyCount={wholeKeys.length} onSave={expireChosen} onClose={close} />}
      {dialog?.kind === "bulk-delete" && <BulkDelete entries={chosen} onConfirm={deleteChosen} onClose={close} />}
    </section>
  );
}

function BulkFailure({ result, verb }: { result: BulkResult<KeyEntry>; verb: string }) {
  const { failed } = result;
  return (
    <>
      {failed.length} could not be {verb}. {failed.length === 1 ? "It is" : "They are"} still selected, so you can try again.
      {failed.slice(0, 5).map(({ item, error }) => <span className="failure-row" key={item.rawKey}><code>{item.fullName}</code>: {errorText(error)}</span>)}
      {failed.length > 5 && <span className="failure-row">and {failed.length - 5} more</span>}
    </>
  );
}

/** A rate limit's requests left, kept current like the expiry next to it. */
function RateLimitLeft({ value }: { value: Parameters<typeof rateLimitSummary>[0] }) {
  return <>{rateLimitSummary(value, useNow())}</>;
}

/** The time left, counting down. For accounts that can write it opens the expiry dialog. */
function Expires({ entry, known, onChange }: { entry: KeyEntry; known: boolean; onChange?: () => void }) {
  const now = useNow();
  const { expiresAt } = entry;
  const text = expiresAt ? countdown(expiresAt, now) : known ? "never" : "unknown";
  const title = expiresAt ? dateTime(expiresAt) : known ? "This key has no expiry" : "This connection doesn't report when keys expire";
  const className = !expiresAt ? "expires muted" : expiresAt - now < MINUTE ? "expires soon" : "expires";
  if (!onChange) return <span className={className} title={title}>{text}</span>;
  return (
    <button type="button" className={`${className} link`} title={`${title}. Click to change it.`} aria-label={`Expires ${text}. Change the expiry of ${entry.fullName}`} onClick={onChange}>{text}</button>
  );
}
