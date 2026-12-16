import { api, type KeyEntry } from "../../api";
import { ConfirmDialog } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { isPartOfKey, plural, typeLabel } from "../../keys";
import { newTtlDraft } from "../../ttl";
import { ExpiryDialog } from "./TtlDialog";

export function DeleteKey({ entry, onClose, onDeleted }: { entry: KeyEntry; onClose: () => void; onDeleted: (message: string) => void }) {
  return (
    <ConfirmDialog
      title="Delete key"
      message={entry.name
        ? <p>Delete {entry.type === "zset" ? "member" : "field"} <code>{entry.key}</code> of {typeLabel(entry.type)} <code>{entry.name}</code>? The rest of it is kept. This cannot be undone.</p>
        : <p>Delete the {typeLabel(entry.type)} <code>{entry.fullName}</code>? This cannot be undone.</p>}
      confirmLabel="Delete"
      danger
      onClose={onClose}
      onConfirm={async () => {
        await api.deleteKey(entry.rawKey);
        onDeleted(`Deleted ${entry.fullName}.`);
      }}
    />
  );
}

export function BulkDelete({ entries, onClose, onConfirm }: { entries: KeyEntry[]; onClose: () => void; onConfirm: () => Promise<void> }) {
  return (
    <ConfirmDialog
      title={`Delete ${plural(entries.length, "row")}`}
      message={(
        <>
          <p>This cannot be undone.{entries.some(isPartOfKey) ? " For hashes and sorted sets, only the fields and members you selected are deleted." : ""}</p>
          <ul className="name-list">{entries.slice(0, 8).map((entry) => <li key={entry.rawKey}><code>{entry.fullName}</code></li>)}</ul>
          {entries.length > 8 && <p className="muted small">and {entries.length - 8} more</p>}
        </>
      )}
      confirmLabel={`Delete ${entries.length}`}
      danger
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

export function BulkExpiry({ entries, keyCount, onClose, onSave }: {
  entries: KeyEntry[];
  /** Whole keys: several selected fields of one hash are one key. */
  keyCount: number;
  onClose: () => void;
  onSave: (ttl: number | null) => Promise<void>;
}) {
  return (
    <ExpiryDialog title={`Set the expiry of ${plural(keyCount, "key")}`} initial={newTtlDraft("3600000")} onSave={onSave} onClose={onClose}>
      <p>This replaces the expiry each key has now. Expired keys are deleted for good.</p>
      {entries.some(isPartOfKey) && (
        <Notice kind="info">Your selection includes hash fields or sorted-set members. The expiry applies to the whole hash or sorted set they belong to, including what you didn't select.</Notice>
      )}
    </ExpiryDialog>
  );
}

export function FlushDialog({ remote, onClose, onFlushed }: { remote: boolean; onClose: () => void; onFlushed: (message: string) => void }) {
  return (
    <ConfirmDialog
      title="Flush database"
      message={<p>Delete <strong>every key</strong> in {remote ? "this namespace" : "this database"}. Accounts and allowed servers are kept. This cannot be undone.</p>}
      confirmLabel="Flush"
      danger
      typeToConfirm="flush"
      onClose={onClose}
      onConfirm={async () => {
        await api.flush();
        onFlushed(`Deleted every key in ${remote ? "this namespace" : "the database"}.`);
      }}
    />
  );
}
