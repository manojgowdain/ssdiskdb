import { useState, type FormEvent } from "react";
import { api, type NewKey } from "../../api";
import { Modal, useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { TtlFields } from "../../components/TtlFields";
import { parseValue } from "../../keys";
import { serverNow } from "../../time";
import { newTtlDraft, resolveTtl } from "../../ttl";
import { ttlOutcome } from "./TtlDialog";

const TYPES: Record<NewKey["type"], { label: string; hint: string }> = {
  string: { label: "string", hint: "One value under one key. Saving replaces the value that is there." },
  hash: { label: "hash field", hint: "One named field inside a hash, such as the email of a user." },
  list: { label: "list", hint: "Items in order, duplicates allowed. New items go at the end of the list." },
  set: { label: "set", hint: "Unique items without an order. Items already in the set are skipped." },
  zset: { label: "sorted-set member", hint: "A member with a score, kept in score order. Good for rankings." },
  json: { label: "JSON document", hint: "A document you can read and change by path. Saving replaces the whole document." }
};

/** One item per line; blank lines are skipped. */
function parseItems(text: string): unknown[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean).map(parseValue);
}

function buildKey(type: NewKey["type"], name: string, key: string, value: string): NewKey {
  switch (type) {
    case "string": return { type, key, value: parseValue(value) };
    case "hash": return { type, name, key, value: parseValue(value) };
    case "zset": {
      const score = Number(value);
      if (value.trim() === "" || !Number.isFinite(score)) throw new Error("The score must be a number.");
      return { type, name, key, score };
    }
    case "json":
      try { return { type, key, value: JSON.parse(value) }; } catch { throw new Error("That isn't valid JSON. Text needs double quotes, and the last item has no comma after it."); }
    default: {
      const items = parseItems(value);
      if (items.length === 0) throw new Error("Enter at least one item.");
      return { type, key, value: items };
    }
  }
}

export function AddKey({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [type, setType] = useState<NewKey["type"]>("string");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [draft, setDraft] = useState(() => newTtlDraft("never"));
  const { busy, error, run } = useSubmit();
  const named = type === "hash" || type === "zset";
  const grows = type === "list" || type === "set";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const entry = buildKey(type, name, key, value);
      const ttl = resolveTtl(draft, serverNow());
      await api.saveKey(ttl === null ? entry : { ...entry, ttl });
      // Adding to a list or set that already exists keeps the expiry it has.
      onSaved(`Saved ${named ? `${name} › ${key}` : key}.${grows && ttl === null ? "" : ` It ${ttlOutcome(ttl)}.`}`);
      onClose();
    });
  };

  return (
    <Modal title="Add key" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label>Type
          <select value={type} onChange={(event) => setType(event.target.value as NewKey["type"])}>
            {Object.entries(TYPES).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <p className="muted small hint">{TYPES[type].hint}</p>
        {named && <label>{type === "hash" ? "Hash name" : "Sorted set name"}<input value={name} onChange={(event) => setName(event.target.value)} required /></label>}
        <label>{type === "hash" ? "Field" : type === "zset" ? "Member" : "Key"}<input value={key} onChange={(event) => setKey(event.target.value)} required /></label>
        <label>{type === "zset" ? "Score" : grows ? "Items, one per line" : type === "json" ? "JSON" : "Value (JSON or text)"}
          {type === "zset"
            ? <input value={value} onChange={(event) => setValue(event.target.value)} inputMode="decimal" required />
            : <textarea className="mono" value={value} onChange={(event) => setValue(event.target.value)} rows={5} spellCheck={false} />}
        </label>
        {type !== "zset" && type !== "json" && (
          <p className="muted small hint">What reads as JSON is stored as JSON: <code>42</code> becomes a number and <code>"42"</code> stays text.</p>
        )}
        <TtlFields draft={draft} onChange={setDraft} legend={type === "hash" ? "This field expires" : type === "zset" ? "This member expires" : "Expires"} />
        {grows && <p className="muted small hint">If the {type} already exists, an expiry you choose applies to all of it. “Never expire” leaves its expiry as it is.</p>}
        <Notice kind="error">{error}</Notice>
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
