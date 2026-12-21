import { useState, type FormEvent } from "react";
import { api, type BackupStorage } from "../../api";
import { ConfirmDialog, useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { PROVIDERS, providerOf } from "../../providers";

/** Where copies go outside this server. The secret key is sent once and never shown again. */
export function StorageConnection({ storage, onSaved }: { storage?: BackupStorage; onSaved: (message: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const done = (message: string) => { setEditing(false); onSaved(message); };
  return (
    <section className="panel" aria-label="Your bucket">
      <div className="panel-head"><h2>Your bucket</h2><span className="muted small">{storage ? "connected" : "not connected"}</span></div>
      {storage && !editing && (
        <div className="stack">
          <dl className="facts">
            <div><dt>Service</dt><dd>{providerOf(storage.endpoint).provider.label}</dd></div>
            <div><dt>Bucket</dt><dd className="wrap">{storage.bucket}</dd></div>
            <div><dt>Folder</dt><dd className="wrap">{storage.prefix || "top level"}</dd></div>
            <div><dt>Region</dt><dd>{storage.region}</dd></div>
            <div><dt>Address</dt><dd className="wrap">{storage.endpoint}</dd></div>
            <div><dt>Access key ID</dt><dd className="wrap">{storage.accessKeyId}</dd></div>
          </dl>
          <div className="toolbar">
            <button type="button" className="ghost" onClick={() => setEditing(true)}>Change</button>
            <button type="button" className="ghost danger" onClick={() => setDisconnecting(true)}>Disconnect</button>
          </div>
        </div>
      )}
      {!storage && !editing && (
        <div className="stack">
          <p className="muted">Keep copies somewhere else, so you can recover even if this server is gone. Any S3-compatible storage works: AWS S3, Cloudflare R2, Backblaze B2, MinIO and others.</p>
          <div><button type="button" onClick={() => setEditing(true)}>Connect a bucket</button></div>
        </div>
      )}
      {editing && <StorageForm storage={storage} onConnected={done} onCancel={() => setEditing(false)} />}
      {disconnecting && (
        <ConfirmDialog
          title="Disconnect the bucket"
          message={<p>This server forgets the address and the keys, and scheduled backups stay on this server only. The backups already in the bucket are not deleted.</p>}
          confirmLabel="Disconnect"
          danger
          onClose={() => setDisconnecting(false)}
          onConfirm={async () => { await api.runBackup({ action: "disconnect" }); onSaved("Disconnected the bucket. Its files are untouched."); }}
        />
      )}
    </section>
  );
}

function StorageForm({ storage, onConnected, onCancel }: { storage?: BackupStorage; onConnected: (message: string) => void; onCancel: () => void }) {
  const [initial] = useState(() => (storage ? providerOf(storage.endpoint) : { provider: PROVIDERS[0], value: "" }));
  const [providerId, setProviderId] = useState(initial.provider.id);
  const [value, setValue] = useState(initial.value);
  const [endpoint, setEndpoint] = useState(storage?.endpoint ?? "");
  const [region, setRegion] = useState(storage?.region ?? "us-east-1");
  const [bucket, setBucket] = useState(storage?.bucket ?? "");
  const [prefix, setPrefix] = useState(storage?.prefix ?? "");
  const [accessKeyId, setAccessKeyId] = useState(storage?.accessKeyId ?? "");
  const [secret, setSecret] = useState("");
  const { busy, error, run } = useSubmit();
  const provider = PROVIDERS.find(({ id }) => id === providerId)!;
  const place = value.trim().toLowerCase();
  const address = provider.endpoint ? (place && provider.endpoint(place)) : endpoint.trim().replace(/\/+$/, "");
  // The server only reuses the stored secret for the same account.
  const canKeepSecret = storage !== undefined && address === storage.endpoint && accessKeyId.trim() === storage.accessKeyId;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api.runBackup({
        action: "connect",
        storage: {
          endpoint: address,
          region: provider.endpoint ? provider.region ?? place : region.trim(),
          bucket: bucket.trim(),
          prefix: prefix.trim(),
          accessKeyId: accessKeyId.trim(),
          secretAccessKey: secret
        }
      });
      onConnected(`Connected to ${bucket.trim()}. A test file was written, listed and deleted.`);
    });
  };

  return (
    <form className="stack" onSubmit={submit} autoComplete="off">
      <label>Service
        <select value={providerId} onChange={(event) => { setProviderId(event.target.value); setValue(""); }}>
          {PROVIDERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <p className="muted small hint">{provider.help}</p>
      {provider.field ? (
        <>
          <label>{provider.field.label}<input value={value} onChange={(event) => setValue(event.target.value)} placeholder={provider.field.placeholder} required spellCheck={false} /></label>
          <p className="muted small hint">{provider.field.hint}{address && <> Address: <code className="wrap">{address}</code></>}</p>
        </>
      ) : (
        <div className="field-row">
          <label>Address<input type="url" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="https://minio.example.com:9000" required spellCheck={false} /></label>
          <label>Region<input value={region} onChange={(event) => setRegion(event.target.value)} required spellCheck={false} /></label>
        </div>
      )}
      <div className="field-row">
        <label>Bucket<input value={bucket} onChange={(event) => setBucket(event.target.value)} required spellCheck={false} /></label>
        <label>Folder (optional)<input value={prefix} onChange={(event) => setPrefix(event.target.value)} placeholder="ssdiskdb/production" spellCheck={false} /></label>
      </div>
      <label>Access key ID<input value={accessKeyId} onChange={(event) => setAccessKeyId(event.target.value)} required autoComplete="off" spellCheck={false} /></label>
      <label>Secret access key<input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} required={!canKeepSecret} placeholder={canKeepSecret ? "Leave empty to keep the one you have" : undefined} autoComplete="new-password" /></label>
      <p className="muted small hint">The keys are stored on this server only, and the secret is never shown again.</p>
      <Notice kind="error">{error}</Notice>
      <div className="toolbar">
        <button type="submit" disabled={busy}>{busy ? "Testing the connection…" : "Test and connect"}</button>
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
