import { useEffect, useState, type FormEvent } from "react";
import { api, type BackupOverview } from "../../api";
import { useSubmit } from "../../components/Modal";
import { Notice } from "../../components/Notice";
import { dateTime, duration, MINUTE } from "../../time";

const INTERVALS: Array<[number, string]> = [[60, "Every hour"], [360, "Every 6 hours"], [720, "Every 12 hours"], [1_440, "Every day"], [10_080, "Every week"]];

export function Schedule({ schedule, connected, onSaved }: { schedule: BackupOverview["schedule"]; connected: boolean; onSaved: (message: string) => void }) {
  const { enabled: savedEnabled, intervalMinutes: savedInterval, keep: savedKeep, upload: savedUpload } = schedule;
  const [enabled, setEnabled] = useState(savedEnabled);
  const [often, setOften] = useState("");
  const [minutes, setMinutes] = useState("");
  const [keep, setKeep] = useState("");
  const [upload, setUpload] = useState(savedUpload);
  const { busy, error, run } = useSubmit();

  // Follow the server's settings when they change, not on every refresh: that would undo what is being typed.
  useEffect(() => {
    setEnabled(savedEnabled);
    setOften(INTERVALS.some(([length]) => length === savedInterval) ? String(savedInterval) : "custom");
    setMinutes(String(savedInterval));
    setKeep(String(savedKeep));
    setUpload(savedUpload);
  }, [savedEnabled, savedInterval, savedKeep, savedUpload]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const intervalMinutes = Number(often === "custom" ? minutes : often);
      await api.runBackup({ action: "schedule", schedule: { enabled, intervalMinutes, keep: Number(keep), upload: upload && connected } });
      onSaved(enabled ? `A backup will be taken every ${duration(intervalMinutes * MINUTE)}.` : "Scheduled backups are off.");
    });
  };

  return (
    <section className="panel" aria-label="Schedule">
      <div className="panel-head"><h2>Schedule</h2><span className="muted small">{savedEnabled ? "on" : "off"}</span></div>
      <form className="stack" onSubmit={submit}>
        <Notice kind="error">{schedule.lastError && `The last scheduled backup failed: ${schedule.lastError}`}</Notice>
        <label className="check-label"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />Take backups automatically</label>
        <div className="field-row">
          <label>How often
            <select value={often} onChange={(event) => setOften(event.target.value)}>
              {INTERVALS.map(([length, label]) => <option key={length} value={length}>{label}</option>)}
              <option value="custom">Another interval</option>
            </select>
          </label>
          {often === "custom" && <label>Minutes between backups<input type="number" min={5} max={525_600} step={1} value={minutes} onChange={(event) => setMinutes(event.target.value)} required /></label>}
          <label>Backups to keep<input type="number" min={1} max={1000} step={1} value={keep} onChange={(event) => setKeep(event.target.value)} required /></label>
        </div>
        <p className="muted small hint">Older scheduled backups are deleted, in each place. Backups you take by hand are never deleted for you.</p>
        <label className="check-label"><input type="checkbox" checked={upload && connected} disabled={!connected} onChange={(event) => setUpload(event.target.checked)} />Also copy each one to my bucket{connected ? "" : " (connect one first)"}</label>
        <p className="muted small hint">{schedule.encrypted
          ? "Scheduled backups are encrypted with the passphrase in SSDISKDB_BACKUP_PASSPHRASE."
          : "Scheduled backups are not encrypted. To encrypt them, start the server with SSDISKDB_BACKUP_PASSPHRASE set."}</p>
        {(schedule.lastRunAt || schedule.nextRunAt) && (
          <dl className="facts">
            {schedule.lastRunAt && <div><dt>Last run</dt><dd>{dateTime(schedule.lastRunAt)}</dd></div>}
            {schedule.nextRunAt && <div><dt>Next run</dt><dd>{dateTime(schedule.nextRunAt)}</dd></div>}
          </dl>
        )}
        <Notice kind="error">{error}</Notice>
        <div><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save schedule"}</button></div>
      </form>
    </section>
  );
}
