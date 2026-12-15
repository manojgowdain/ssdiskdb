import { useState, type FormEvent } from "react";
import { api, type KeyEntry, type NewKey } from "../../api";
import { CopyButton } from "../../components/Feedback";
import { Modal, useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { TtlFields } from "../../components/TtlFields";
import { hasBinary, isEditable, logicalName, typeLabel } from "../../keys";
import { countdown, dateTime, serverNow, useNow } from "../../time";
import { newTtlDraft, resolveTtl } from "../../ttl";
import { formatValue } from "../../wire";
import { ttlOutcome } from "./TtlDialog";

interface Props {
  entry: KeyEntry;
  writable: boolean;
  /** False when the connection doesn't report expiry times. */
  known: boolean;
  onSaved: (message: string) => void;
  onChangeExpiry: () => void;
  onClose: () => void;
}

export function ViewKey(props: Props) {
  const { entry, writable, known, onChangeExpiry, onClose } = props;
  const [editing, setEditing] = useState(false);
  const now = useNow();
  const editable = isEditable(entry);
  return (
    <Modal title={entry.fullName} onClose={onClose} wide>
      <div className="stack">
        <dl className="facts">
          <div><dt>Type</dt><dd>{typeLabel(entry.type)}</dd></div>
          <div><dt>Namespace</dt><dd>{entry.server}</dd></div>
          <div><dt>Expires</dt><dd>{entry.expiresAt ? <span title={dateTime(entry.expiresAt)}>{countdown(entry.expiresAt, now)}</span> : known ? "never" : "unknown"}</dd></div>
          <div><dt>Stored as</dt><dd className="mono wrap">{entry.rawKey}</dd></div>
        </dl>
        {editing
          ? <EditValue {...props} onCancel={() => setEditing(false)} />
          : (
            <>
              <pre className="value" tabIndex={0} aria-label="Value">{formatValue(entry.value)}</pre>
              {writable && !editable && (
                <p className="muted small">{hasBinary(entry.value)
                  ? "This value holds binary data, which can't be edited as text here."
                  : "To change part of it, run one of its commands on the Operations page."}</p>
              )}
              <div className="modal-footer">
                <CopyButton text={logicalName(entry.rawKey)} label="Copy key" />
                <CopyButton text={formatValue(entry.value)} label="Copy value" />
                <span className="spacer" />
                {writable && <button type="button" className="ghost" onClick={onChangeExpiry}>Change expiry</button>}
                {writable && editable && <button type="button" onClick={() => setEditing(true)}>Edit value</button>}
                <button type="button" className="ghost" onClick={onClose}>Close</button>
              </div>
            </>
          )}
      </div>
    </Modal>
  );
}

function EditValue({ entry, known, onSaved, onClose, onCancel }: Props & { onCancel: () => void }) {
  // Text stays text: guessing would turn the string "42" into the number 42.
  const [format, setFormat] = useState<"text" | "json">(entry.type !== "json" && typeof entry.value === "string" ? "text" : "json");
  const [text, setText] = useState(() => (format === "text" ? String(entry.value) : JSON.stringify(entry.value, null, 2)));
  const [draft, setDraft] = useState(() => newTtlDraft(known && !entry.expiresAt ? "never" : "keep"));
  const { busy, error, run } = useSubmit();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      let value: unknown = text;
      if (format === "json") {
        try { value = JSON.parse(text); } catch { throw new Error("That isn't valid JSON. Fix it, or store it as text if the value is meant to be text."); }
      }
      // Saving without an expiry removes the one the key has, so an unknown one needs a decision.
      if (!known && draft.choice === "keep") throw new Error("Choose when it expires.");
      const ttl = resolveTtl(draft, serverNow(), entry.expiresAt);
      const name = logicalName(entry.rawKey);
      const target: NewKey = entry.type === "hash"
        ? { type: "hash", name, key: entry.key, value }
        : { type: entry.type as "string" | "json", key: name, value };
      await api.saveKey(ttl === null ? target : { ...target, ttl });
      onSaved(`Saved ${entry.fullName}. It ${ttlOutcome(ttl)}.`);
      onClose();
    });
  };

  return (
    <form className="stack" onSubmit={submit}>
      {entry.type !== "json" && (
        <label>Store as
          <select value={format} onChange={(event) => setFormat(event.target.value as typeof format)}>
            <option value="text">Text, exactly as typed</option>
            <option value="json">JSON (objects, lists, numbers, true, false)</option>
          </select>
        </label>
      )}
      <label>New value<textarea className="mono" rows={10} value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} /></label>
      <TtlFields
        draft={draft}
        onChange={setDraft}
        keepLabel={entry.expiresAt ? "Keep the current expiry" : undefined}
        legend={entry.type === "hash" ? "This field expires" : "Expires"}
      />
      {!known && <p className="muted small hint">This connection doesn't report the current expiry, and saving replaces it, so please choose one.</p>}
      <Notice kind="error">{error}</Notice>
      <div className="modal-footer">
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save value"}</button>
      </div>
    </form>
  );
}
