import { useState, type FormEvent } from "react";
import { api } from "../../api";
import { bytes } from "../../charts";
import { Modal, useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { plural } from "../../keys";

export function CreateBackup({ connected, onSaved, onClose }: { connected: boolean; onSaved: (message: string) => void; onClose: () => void }) {
  const [encrypt, setEncrypt] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [upload, setUpload] = useState(connected);
  const { busy, error, run } = useSubmit();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (encrypt && passphrase !== again) throw new Error("The two passphrases are different.");
      const result = await api.runBackup<{ name: string; records: number; bytes: number }>({
        action: "create", ...(encrypt ? { passphrase } : {}), ...(upload ? { upload } : {})
      });
      onSaved(result ? `Saved ${result.name}: ${plural(result.records, "record")}, ${bytes(result.bytes)}${upload ? ", here and in your bucket" : ""}.` : "Saved the backup.");
      onClose();
    });
  };

  return (
    <Modal title="Back up now" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p>This saves all keys, queues, consumer groups and locks as they are right now. Apps can keep reading and writing meanwhile.</p>
        <label className="check-label"><input type="checkbox" checked={encrypt} onChange={(event) => setEncrypt(event.target.checked)} />Encrypt it with a passphrase</label>
        {encrypt && (
          <>
            <label>Passphrase (8 characters or more)<input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} required minLength={8} autoComplete="new-password" /></label>
            <label>Passphrase again<input type="password" value={again} onChange={(event) => setAgain(event.target.value)} required autoComplete="new-password" /></label>
            <Notice kind="info">Write the passphrase down. SSDiskDB doesn't keep it, and nobody can open the backup without it.</Notice>
          </>
        )}
        {connected
          ? <label className="check-label"><input type="checkbox" checked={upload} onChange={(event) => setUpload(event.target.checked)} />Also copy it to my bucket</label>
          : <p className="muted small">Connect a bucket first if you also want a copy outside this server.</p>}
        <Notice kind="error">{error}</Notice>
        <div className="modal-footer">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit" disabled={busy}>{busy ? "Backing up…" : "Back up"}</button>
        </div>
      </form>
    </Modal>
  );
}
