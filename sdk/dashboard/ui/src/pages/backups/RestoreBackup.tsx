import { useState, type FormEvent } from "react";
import { api, type BackupItem, type RestoreRequest } from "../../api";
import { Modal, useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { plural } from "../../keys";
import { dateTime } from "../../time";

const CONFIRM_WORD = "replace";

export function RestoreBackup({ item, onRestored, onClose }: { item: BackupItem; onRestored: (message: string) => void; onClose: () => void }) {
  const [mode, setMode] = useState<RestoreRequest["mode"]>("replace");
  const [typed, setTyped] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const { busy, error, run } = useSubmit();
  // For a backup that is only in the bucket, nobody has looked inside yet.
  const maybeEncrypted = item.encrypted === undefined;
  const ready = (mode === "merge" || typed === CONFIRM_WORD) && (!item.encrypted || passphrase !== "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    void run(async () => {
      const result = await api.restoreBackup({ name: item.name, mode, ...(passphrase ? { passphrase } : {}) });
      const skipped = result.skippedExpired ? ` ${plural(result.skippedExpired, "record")} had expired since and ${result.skippedExpired === 1 ? "was" : "were"} left out.` : "";
      onRestored(`Restored ${plural(result.restored, "record")}.${skipped} Your data from before the restore is saved as ${result.safetyBackup}.`);
      onClose();
    });
  };

  return (
    <Modal title="Restore a backup" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p>Bring back <code className="wrap">{item.name}</code>{item.createdAt ? `, taken ${dateTime(item.createdAt)}` : ""}.</p>
        <fieldset className="options">
          <legend>What should happen to the data you have now?</legend>
          <label className="option">
            <input type="radio" name="restore-mode" checked={mode === "replace"} onChange={() => setMode("replace")} />
            <span><strong>Replace it</strong><span className="muted small">Deletes every key, then loads the backup. You end up with exactly what is in the backup.</span></span>
          </label>
          <label className="option">
            <input type="radio" name="restore-mode" checked={mode === "merge"} onChange={() => setMode("merge")} />
            <span><strong>Merge into it</strong><span className="muted small">Keys from the backup overwrite keys with the same name. All other keys stay.</span></span>
          </label>
        </fieldset>
        <Notice kind="info">A safety copy of your current data is taken first. If you change your mind, restore that one.</Notice>
        {(item.encrypted || maybeEncrypted) && (
          <label>{item.encrypted ? "Passphrase of this backup" : "Passphrase, if this backup is encrypted"}
            <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} required={item.encrypted} autoComplete="off" />
          </label>
        )}
        {mode === "replace" && (
          <label>
            <span>Type <code>{CONFIRM_WORD}</code> to confirm</span>
            <input value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" />
          </label>
        )}
        <Notice kind="error">{error}</Notice>
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={onClose}>{busy ? "Close" : "Cancel"}</button>
          <button type="submit" className={mode === "replace" ? "danger" : undefined} disabled={!ready || busy}>{busy ? "Restoring…" : mode === "replace" ? "Replace all data" : "Merge backup"}</button>
        </div>
      </form>
    </Modal>
  );
}
