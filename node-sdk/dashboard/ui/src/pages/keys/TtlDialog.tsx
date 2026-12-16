import { useState, type FormEvent, type ReactNode } from "react";
import { api, type KeyEntry } from "../../api";
import { Modal, useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { TtlFields } from "../../components/TtlFields";
import { isPartOfKey, typeLabel } from "../../keys";
import { countdown, dateTime, duration, serverNow, toLocalInput, useNow } from "../../time";
import { newTtlDraft, resolveTtl, type TtlDraft } from "../../ttl";

/** "expires in 4 min" or "never expires", to finish a sentence about what was saved. */
export function ttlOutcome(ttl: number | null): string {
  return ttl === null ? "never expires" : `expires in ${duration(Math.max(1_000, ttl))}`;
}

/** The choice of an expiry, shared by the dialogs for one key and for many. `onSave` gets ms, or null for never. */
export function ExpiryDialog({ title, children, initial, onSave, onClose }: {
  title: string;
  children: ReactNode;
  initial: TtlDraft;
  onSave: (ttl: number | null) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const { busy, error, run } = useSubmit();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => { await onSave(resolveTtl(draft, serverNow())); onClose(); });
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {children}
        <TtlFields draft={draft} onChange={setDraft} />
        <Notice kind="error">{error}</Notice>
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save expiry"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function TtlDialog({ entry, known, onSaved, onClose }: {
  entry: KeyEntry;
  /** False when the connection doesn't report expiry times. */
  known: boolean;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const now = useNow();
  const whole = isPartOfKey(entry);
  const name = whole ? entry.name : entry.fullName;
  const initial: TtlDraft = entry.expiresAt && entry.expiresAt > now
    ? { ...newTtlDraft("date"), date: toLocalInput(entry.expiresAt) }
    : newTtlDraft("never");
  return (
    <ExpiryDialog
      title={`Expiry of ${name}`}
      initial={initial}
      onClose={onClose}
      onSave={async (ttl) => {
        await api.setTtl(entry.rawKey, ttl);
        onSaved(`${name} now ${ttlOutcome(ttl)}.`);
      }}
    >
      <p>
        {!known ? "This connection doesn't report when keys expire. Whatever you choose here replaces the current expiry."
          : entry.expiresAt ? <>Right now it expires <strong>{countdown(entry.expiresAt, now)}</strong>, on {dateTime(entry.expiresAt)}.</>
            : "Right now it never expires."}
        {" "}Expired keys are deleted for good.
      </p>
      {whole && (
        <Notice kind="info">
          This applies to the whole {typeLabel(entry.type)} <code>{entry.name}</code>: every {entry.type === "hash" ? "field" : "member"} gets the same expiry, not only <code>{entry.key}</code>.
        </Notice>
      )}
    </ExpiryDialog>
  );
}
