/** `ssdiskdb backups`: the backup folder, schedule and object storage the dashboard also manages. */
import process from "node:process";
import type { BackupOverview } from "../core/backup-manager.ts";
import { formatBytes } from "./usage.ts";

export const BACKUPS_HELP = `
ssdiskdb backups - manage backups and copies in S3-compatible storage

Usage:
  ssdiskdb backups [list]                     Backups here and in the connected storage
  ssdiskdb backups create [--encrypt] [--upload]
  ssdiskdb backups upload <name>              Copy a backup to the connected storage
  ssdiskdb backups fetch <name>               Copy a backup from the connected storage
  ssdiskdb backups restore <name> --yes [--merge]
                                              Saves the current data first, then restores
  ssdiskdb backups delete <name> --yes [--remote]
  ssdiskdb backups schedule --every <minutes> [--keep <n>] [--upload]
  ssdiskdb backups schedule --off
  ssdiskdb backups connect --endpoint <url> --region <region> --bucket <name> [--folder <path>]
                                              Reads the keys from AWS_ACCESS_KEY_ID and
                                              AWS_SECRET_ACCESS_KEY, then tests them
  ssdiskdb backups disconnect                 Forgets the keys; stored backups stay

Options:
  --path <folder>           Database folder
  --json                    Print JSON
  --passphrase-file <file>  Passphrase of an encrypted backup (or SSDISKDB_BACKUP_PASSPHRASE)

Endpoints:
  AWS S3         https://s3.<region>.amazonaws.com
  Cloudflare R2  https://<account-id>.r2.cloudflarestorage.com   (region: auto)
  Backblaze B2   https://s3.<region>.backblazeb2.com
  MinIO          http://localhost:9000                           (region: us-east-1)
`;

/** Runs one action against the database, directly or through its running server. */
export type ManageBackups = (action: string, input: Record<string, unknown>) => Promise<any>;

function formatOverview(overview: BackupOverview): string {
  const lines = [`Backups in ${overview.directory}${overview.storage ? ` and ${overview.storage.bucket} (${new URL(overview.storage.endpoint).host})` : ""}`, ""];
  if (overview.backups.length === 0) lines.push("  None yet. Take one with: ssdiskdb backups create");
  for (const backup of overview.backups) {
    const places = backup.places.map((place) => place === "local" ? "here" : "storage").join(" + ");
    const notes = [backup.encrypted ? "encrypted" : "", backup.error ? `damaged: ${backup.error}` : ""].filter(Boolean).join(", ");
    lines.push(`  ${backup.name}  ${formatBytes(backup.bytes).padStart(9)}  ${places}${notes ? `  (${notes})` : ""}`);
  }
  if (overview.storageError) lines.push("", `Connected storage does not answer: ${overview.storageError}`);
  const { schedule } = overview;
  lines.push("", schedule.enabled
    ? `Schedule: every ${schedule.intervalMinutes} min, keeping ${schedule.keep}${schedule.upload ? ", uploaded" : ""}${schedule.encrypted ? ", encrypted" : ""}. It runs while 'ssdiskdb start' or the service runs.`
    : "Schedule: off");
  if (schedule.lastRunAt) lines.push(`Last scheduled backup: ${schedule.lastRunAt}${schedule.lastError ? ` (failed: ${schedule.lastError})` : ""}`);
  return lines.join("\n");
}

export async function runBackupsCommand(args: string[], manage: ManageBackups, passphrase: (required: boolean) => string | undefined): Promise<void> {
  if (args.includes("--help") || args[0] === "help") {
    console.log(BACKUPS_HELP);
    return;
  }
  const value = (flag: string) => {
    const index = args.indexOf(flag);
    return index < 0 ? undefined : args[index + 1];
  };
  const required = (flag: string) => value(flag) ?? (() => { throw new Error(`${flag} is required. See: ssdiskdb backups --help`); })();
  const whole = (flag: string, fallback?: number) => {
    const raw = value(flag);
    if (raw === undefined && fallback !== undefined) return fallback;
    if (!/^\d+$/.test(raw ?? "")) throw new Error(`${flag} needs a whole number`);
    return Number(raw);
  };
  const action = !args[0] || args[0].startsWith("--") ? "list" : args[0];
  const name = () => {
    if (!args[1] || args[1].startsWith("--")) throw new Error(`Usage: ssdiskdb backups ${action} <name>`);
    return args[1];
  };
  const confirm = (what: string) => {
    if (!args.includes("--yes")) throw new Error(`${what} Add --yes to confirm.`);
  };
  const done = (result: unknown, text: string) => console.log(args.includes("--json") ? JSON.stringify(result ?? { ok: true }, null, 2) : text);

  if (action === "list") {
    const overview = await manage("list", {});
    done(overview, formatOverview(overview));
  } else if (action === "create") {
    const result = await manage("create", { passphrase: args.includes("--encrypt") ? passphrase(true) : undefined, upload: args.includes("--upload") });
    done(result, `Backup ${result.name}: ${result.records} records, ${formatBytes(result.bytes)}${args.includes("--upload") ? ", uploaded" : ""}`);
  } else if (action === "upload") {
    done(await manage("upload", { name: name() }), `Uploaded ${name()}`);
  } else if (action === "fetch") {
    done(await manage("fetch", { name: name() }), `Fetched ${name()}`);
  } else if (action === "delete") {
    const place = args.includes("--remote") ? "remote" : "local";
    confirm(`This deletes ${name()} from ${place === "remote" ? "the connected storage" : "this server"} for good.`);
    done(await manage("delete", { name: name(), place }), `Deleted ${name()}`);
  } else if (action === "restore") {
    const mode = args.includes("--merge") ? "merge" : "replace";
    confirm(mode === "merge" ? `This overwrites the keys that are in ${name()}.` : `This replaces all current data with ${name()}.`);
    const result = await manage("restore", { name: name(), mode, passphrase: passphrase(false) });
    done(result, `Restored ${result.restored} records (${mode}). The data from before is in ${result.safetyBackup}`);
  } else if (action === "schedule") {
    const { schedule } = await manage("list", {});
    const next = args.includes("--off")
      ? { ...schedule, enabled: false }
      : { enabled: true, intervalMinutes: whole("--every"), keep: whole("--keep", schedule.keep), upload: args.includes("--upload") };
    await manage("schedule", { schedule: next });
    done(next, next.enabled ? `Backing up every ${next.intervalMinutes} min, keeping ${next.keep}, while the server runs.` : "Scheduled backups are off.");
  } else if (action === "connect") {
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
    if (!accessKeyId || !secretAccessKey) throw new Error("Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in the environment; other users could read keys on the command line.");
    const storage = { endpoint: required("--endpoint"), region: required("--region"), bucket: required("--bucket"), prefix: value("--folder") ?? "", accessKeyId, secretAccessKey };
    await manage("connect", { storage });
    done({ connected: true }, `Connected to ${storage.bucket}. The keys can write, list and delete.`);
  } else if (action === "disconnect") {
    done(await manage("disconnect", {}), "Disconnected. Backups already in the bucket stay there.");
  } else {
    throw new Error(`Unknown backups command: ${action}. See: ssdiskdb backups --help`);
  }
}
