import { useRef, useState, type ChangeEvent } from "react";
import { api, type BackupItem, type BackupPlace } from "../api";
import { bytes } from "../charts";
import { EmptyState, Skeleton } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { ConfirmDialog } from "../components/Modal";
import { Notice } from "../components/Notice";
import { useInterval } from "../hooks";
import { errorText, useLoader } from "../session";
import { dateTime } from "../time";
import { CreateBackup } from "./backups/CreateBackup";
import { RestoreBackup } from "./backups/RestoreBackup";
import { Schedule } from "./backups/Schedule";
import { StorageConnection } from "./backups/StorageConnection";

const BACKUP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.ssdbak$/;
const PLACES: Record<BackupPlace, { label: string; inWords: string }> = {
  local: { label: "This server", inWords: "this server" },
  remote: { label: "Bucket", inWords: "your bucket" }
};

/** Where a backup came from, read from its name. */
function origin(name: string): string {
  if (name.startsWith("ssdiskdb-")) return "Taken by hand";
  if (name.startsWith("auto-")) return "Scheduled";
  if (name.startsWith("before-restore-")) return "Safety copy before a restore";
  return "Added from a file";
}

type Dialog = { kind: "create" } | { kind: "restore"; item: BackupItem } | { kind: "delete"; item: BackupItem; place: BackupPlace };

export function Backups() {
  const { data, error, loading, reload } = useLoader(() => api.backups(), []);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);

  // While something runs on the server, keep looking until it is done.
  useInterval(reload, 3_000, Boolean(data?.busy));

  const close = () => setDialog(null);
  const succeeded = (text: string) => { setMessage(text); setFailure(null); reload(); };
  const act = async (doing: string, action: () => Promise<unknown>, done: string) => {
    setWorking(doing);
    setMessage(null);
    setFailure(null);
    try { await action(); setMessage(done); } catch (problem) { setFailure(errorText(problem)); } finally { setWorking(null); reload(); }
  };

  const addFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setMessage(null);
    if (!BACKUP_NAME.test(file.name)) {
      return setFailure("Choose a file that ends in .ssdbak. Its name may only have letters, digits, dots, dashes and underscores.");
    }
    void act(`Adding ${file.name} (${bytes(file.size)})…`, () => api.addBackupFile(file), `Added ${file.name}. The server checked that it is complete.`);
  };

  if (!data) {
    if (error) return <Notice kind="error">Couldn't load the backups: {error}</Notice>;
    return <div className="panel"><Skeleton lines={6} label="Looking for backups…" /></div>;
  }
  const busy = working !== null || Boolean(data.busy);
  const connected = Boolean(data.storage);

  return (
    <div className="overview">
      <div className="toolbar">
        <button type="button" disabled={busy} onClick={() => setDialog({ kind: "create" })}>Back up now</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => filePicker.current?.click()}>Add from a file…</button>
        <input ref={filePicker} type="file" accept=".ssdbak" aria-label="Backup file from this computer" className="sr-only" tabIndex={-1} onChange={addFile} />
        <button type="button" className="ghost" onClick={reload} disabled={loading}><Icon name="reload" size={15} />Reload</button>
      </div>
      {busy && <Notice kind="info">{working ?? `Please wait: ${data.busy}.`}</Notice>}
      <Notice kind="success">{message}</Notice>
      <Notice kind="error">{failure ?? error}</Notice>
      {data.storageError && <Notice kind="error">Couldn't reach your bucket, so its backups are missing from this list: {data.storageError}</Notice>}

      <section className="panel" aria-label="Your backups">
        <div className="panel-head"><h2>Your backups</h2></div>
        {data.backups.length === 0
          ? <EmptyState icon="backups" title="No backups yet">Choose “Back up now” to take the first one, or turn on the schedule below.</EmptyState>
          : (
            <div className="table-wrap">
              <table className="backups-table" aria-label="Backups">
                <thead><tr><th>Backup</th><th className="number">Size</th><th>Copies</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {data.backups.map((item) => (
                    <BackupRow key={item.name} item={item} connected={connected} busy={busy}
                      onRestore={() => setDialog({ kind: "restore", item })}
                      onDelete={(place) => setDialog({ kind: "delete", item, place })}
                      onUpload={() => void act(`Copying ${item.name} to your bucket…`, () => api.runBackup({ action: "upload", name: item.name }), `Copied ${item.name} to your bucket.`)}
                      onFetch={() => void act(`Copying ${item.name} to this server…`, () => api.runBackup({ action: "fetch", name: item.name }), `Copied ${item.name} to this server.`)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <p className="muted small panel-note">
          Backups on this server are in <code className="wrap">{data.directory}</code>.{connected ? "" : " That doesn't help if the disk fails, so download a copy or connect a bucket."}
        </p>
      </section>

      <div className="overview-grid">
        <Schedule schedule={data.schedule} connected={connected} onSaved={succeeded} />
        <StorageConnection storage={data.storage} onSaved={succeeded} />
      </div>

      {dialog?.kind === "create" && <CreateBackup connected={connected} onSaved={succeeded} onClose={close} />}
      {dialog?.kind === "restore" && <RestoreBackup item={dialog.item} onRestored={succeeded} onClose={close} />}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title="Delete backup"
          message={(
            <p>
              Delete <code className="wrap">{dialog.item.name}</code> from {PLACES[dialog.place].inWords}?{" "}
              {dialog.item.places.length > 1 ? `The copy ${dialog.place === "local" ? "in your bucket" : "on this server"} stays.` : "This is the only copy listed here. This cannot be undone."}
            </p>
          )}
          confirmLabel="Delete"
          danger
          onClose={close}
          onConfirm={async () => {
            await api.runBackup({ action: "delete", name: dialog.item.name, place: dialog.place });
            succeeded(`Deleted ${dialog.item.name} from ${PLACES[dialog.place].inWords}.`);
          }}
        />
      )}
    </div>
  );
}

function BackupRow({ item, connected, busy, onRestore, onDelete, onUpload, onFetch }: {
  item: BackupItem;
  connected: boolean;
  busy: boolean;
  onRestore: () => void;
  onDelete: (place: BackupPlace) => void;
  onUpload: () => void;
  onFetch: () => void;
}) {
  const here = item.places.includes("local");
  const there = item.places.includes("remote");
  const details = [
    origin(item.name),
    item.records === undefined ? null : `${item.records.toLocaleString("en-US")} records`,
    item.encrypted ? "encrypted" : null
  ].filter(Boolean).join(" · ");
  return (
    <tr>
      <td>
        <strong>{item.createdAt ? dateTime(item.createdAt) : "Unknown date"}</strong>
        <div className="muted small">{details}</div>
        <div className="mono small wrap">{item.name}</div>
        {item.error && <div className="small problem"><Icon name="critical" size={14} /> This file can't be used: {item.error}</div>}
      </td>
      <td className="number nowrap">{bytes(item.bytes)}</td>
      <td>
        <ul className="places">
          {item.places.map((place) => (
            <li key={place}>
              <span className="badge">{PLACES[place].label}</span>
              <a className="small" href={api.backupFileUrl(item.name, place)} download={item.name} aria-label={`Download ${item.name} from ${PLACES[place].inWords}`}>Download</a>
              <button type="button" className="link danger small" disabled={busy} aria-label={`Delete ${item.name} from ${PLACES[place].inWords}`} onClick={() => onDelete(place)}>Delete</button>
            </li>
          ))}
        </ul>
      </td>
      <td className="actions">
        {connected && here && !there && <button type="button" className="ghost small-button" disabled={busy} aria-label={`Copy ${item.name} to your bucket`} onClick={onUpload}>Copy to bucket</button>}
        {there && !here && <button type="button" className="ghost small-button" disabled={busy} aria-label={`Copy ${item.name} to this server`} onClick={onFetch}>Copy to server</button>}
        <button type="button" className="ghost small-button" disabled={busy || Boolean(item.error)} aria-label={`Restore ${item.name}`} onClick={onRestore}>Restore…</button>
      </td>
    </tr>
  );
}
