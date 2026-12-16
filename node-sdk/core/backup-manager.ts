/**
 * Backup management for a running database: a folder of backup files on this
 * server, optionally copied to S3-compatible object storage, with a schedule
 * and retention. The dashboard's Backups page and `ssdiskdb backups` use it.
 *
 * File names say where a backup came from, and the schedule only ever deletes
 * its own:
 *   ssdiskdb-<time>.ssdbak        taken by hand
 *   auto-<time>.ssdbak            taken by the schedule
 *   before-restore-<time>.ssdbak  safety copy taken just before a restore
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BACKUP_EXTENSION, listBackups, verifyBackup } from "./backup.ts";
import type { BackupOptions, BackupResult, RestoreOptions, RestoreResult } from "./backup.ts";
import type { ConfigStore } from "./config-store.ts";
import { ObjectStorage, validateObjectStorage } from "./object-storage.ts";
import type { ObjectStorageOptions } from "./object-storage.ts";

const SETTINGS_KEY = "backup-manager:settings";
const LAST_RUN_KEY = "backup-manager:last-run";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.ssdbak$/;
const MINUTE = 60_000;

export type BackupPlace = "local" | "remote";

export interface BackupSchedule {
  enabled: boolean;
  intervalMinutes: number;
  /** How many scheduled backups to keep, in each place. */
  keep: number;
  /** Also upload each scheduled backup to the connected storage. */
  upload: boolean;
}

export interface BackupListItem {
  name: string;
  bytes: number;
  createdAt?: string;
  /** Known only for files on this server. */
  records?: number;
  encrypted?: boolean;
  error?: string;
  places: BackupPlace[];
}

export interface BackupOverview {
  directory: string;
  backups: BackupListItem[];
  /** `encrypted`: SSDISKDB_BACKUP_PASSPHRASE is set, so scheduled backups are encrypted. */
  schedule: BackupSchedule & { encrypted: boolean; lastRunAt?: string; nextRunAt?: string; lastError?: string };
  /** The connected storage, without its secret key. */
  storage?: Omit<ObjectStorageOptions, "secretAccessKey">;
  storageError?: string;
  /** What is running right now, if anything. */
  busy?: string;
}

/** Another backup task is running. */
export class BackupBusyError extends Error {
  constructor(task: string) {
    super(`Please wait: ${task}`);
    this.name = "BackupBusyError";
  }
}

export interface BackupManagerHost {
  backup(file: string, options?: BackupOptions): Promise<BackupResult>;
  restore(file: string, options?: RestoreOptions): Promise<RestoreResult>;
}

interface Settings { storage?: ObjectStorageOptions; schedule: BackupSchedule }

const DEFAULT_SCHEDULE: BackupSchedule = { enabled: false, intervalMinutes: 1440, keep: 7, upload: false };

function checkedName(name: unknown): string {
  if (typeof name !== "string" || !NAME.test(name)) throw new TypeError(`A backup name uses letters, digits, '.', '_' and '-' and ends in ${BACKUP_EXTENSION}`);
  return name;
}

const stamp = () => new Date().toISOString().replace(/[-:.]/g, "");

export class BackupManager {
  readonly directory: string;
  private timer?: ReturnType<typeof setTimeout>;
  private busy?: string;
  private current?: Promise<unknown>;
  private started = false;
  private lastError?: string;

  /** `fixedSchedule`: backups are already scheduled by connect() or `start --backup-dir`, into the same folder. */
  constructor(private host: BackupManagerHost, private config: ConfigStore, directory: string, private fixedSchedule = false) {
    this.directory = path.resolve(directory);
  }

  // --- settings ---------------------------------------------------------------

  private settings(): Settings {
    const stored = this.config.getMeta(SETTINGS_KEY);
    const parsed = stored ? JSON.parse(stored) as Partial<Settings> : {};
    return { storage: parsed.storage, schedule: { ...DEFAULT_SCHEDULE, ...parsed.schedule } };
  }

  private save(settings: Settings): void {
    this.config.setMeta(SETTINGS_KEY, JSON.stringify(settings));
  }

  private storage(): ObjectStorage {
    const { storage } = this.settings();
    if (!storage) throw new TypeError("No object storage is connected yet");
    return new ObjectStorage(storage);
  }

  /**
   * Connects object storage after proving the keys can write, list and delete.
   * An empty secret keeps the stored one, for the same endpoint and key only.
   */
  async connectStorage(input: ObjectStorageOptions): Promise<void> {
    const previous = this.settings().storage;
    const sameAccount = previous && input?.accessKeyId === previous.accessKeyId && String(input.endpoint).replace(/\/+$/, "") === previous.endpoint;
    const storage = validateObjectStorage({ ...input, secretAccessKey: input?.secretAccessKey || (sameAccount ? previous.secretAccessKey : "") });
    const client = new ObjectStorage(storage);
    const probe = `ssdiskdb-connection-test-${stamp()}.txt`;
    await this.makeDirectory();
    const file = path.join(this.directory, probe);
    try {
      await fs.promises.writeFile(file, "SSDiskDB connection test. Safe to delete.\n");
      await client.upload(file, probe);
      await client.list();
      await client.remove(probe);
    } finally {
      await fs.promises.rm(file, { force: true });
    }
    this.save({ ...this.settings(), storage });
  }

  /** Forgets the storage and its keys. Backups already in the bucket stay there. */
  disconnectStorage(): void {
    this.save({ schedule: { ...this.settings().schedule, upload: false } });
  }

  setSchedule(input: BackupSchedule): void {
    if (this.fixedSchedule) throw new TypeError("This server was started with its own backup schedule (--backup-dir and --backup-interval). Start it without them to schedule backups here.");
    const { storage } = this.settings();
    const whole = (value: unknown, label: string, min: number, max: number): number => {
      if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) throw new RangeError(`${label} must be a whole number from ${min} to ${max}`);
      return value as number;
    };
    if (input?.upload && !storage) throw new TypeError("Connect object storage before uploading scheduled backups");
    this.save({
      storage,
      schedule: {
        enabled: input?.enabled === true,
        intervalMinutes: whole(input?.intervalMinutes, "The interval in minutes", 5, 525_600),
        keep: whole(input?.keep, "The number of backups to keep", 1, 1000),
        upload: input?.upload === true
      }
    });
    this.plan();
  }

  // --- backups ----------------------------------------------------------------

  async overview(): Promise<BackupOverview> {
    const { storage, schedule } = this.settings();
    const items = new Map<string, BackupListItem>();
    for (const file of await listBackups(this.directory)) {
      const name = path.basename(file.path);
      items.set(name, { name, bytes: file.bytes, createdAt: file.createdAt, records: file.records, encrypted: file.encrypted, error: file.error, places: ["local"] });
    }
    let storageError: string | undefined;
    if (storage) {
      try {
        for (const object of await new ObjectStorage(storage).list()) {
          if (!NAME.test(object.name)) continue;
          const local = items.get(object.name);
          if (local) local.places.push("remote");
          else items.set(object.name, { name: object.name, bytes: object.bytes, createdAt: object.modifiedAt, places: ["remote"] });
        }
      } catch (error: any) {
        storageError = error?.message ?? String(error);
      }
    }
    const lastRun = this.lastRun();
    return {
      directory: this.directory,
      backups: [...items.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
      schedule: {
        ...schedule,
        encrypted: Boolean(process.env.SSDISKDB_BACKUP_PASSPHRASE),
        lastRunAt: lastRun ? new Date(lastRun).toISOString() : undefined,
        nextRunAt: schedule.enabled && this.started ? new Date(this.dueAt(schedule)).toISOString() : undefined,
        lastError: this.lastError
      },
      storage: storage && { endpoint: storage.endpoint, region: storage.region, bucket: storage.bucket, prefix: storage.prefix, accessKeyId: storage.accessKeyId },
      storageError,
      busy: this.busy
    };
  }

  /** Takes a backup now. With `upload`, also copies it to the connected storage. */
  async create(options: { passphrase?: string; upload?: boolean } = {}): Promise<{ name: string; records: number; bytes: number }> {
    const passphrase = options.passphrase || undefined;
    if (passphrase !== undefined && (typeof passphrase !== "string" || passphrase.length < 8)) {
      throw new TypeError("A backup passphrase needs at least 8 characters");
    }
    const storage = options.upload ? this.storage() : undefined;
    return this.exclusive("a backup is being taken", async () => {
      const name = `ssdiskdb-${stamp()}${BACKUP_EXTENSION}`;
      const result = await this.host.backup(path.join(this.directory, name), { passphrase });
      if (storage) {
        try {
          await storage.upload(result.path, name);
        } catch (error: any) {
          throw new Error(`The backup is saved on this server, but the upload failed: ${error?.message ?? error}`);
        }
      }
      return { name, records: result.records, bytes: result.bytes };
    });
  }

  async upload(name: string): Promise<void> {
    const file = this.localFile(name);
    const storage = this.storage();
    return this.exclusive(`${name} is being uploaded`, () => storage.upload(file, name));
  }

  /** Copies a backup from the connected storage to this server. */
  async fetch(name: string): Promise<void> {
    const file = path.join(this.directory, checkedName(name));
    const storage = this.storage();
    return this.exclusive(`${name} is being downloaded`, async () => {
      await this.makeDirectory();
      await storage.download(name, file);
    });
  }

  /** Deletes a backup from one place; the other copy, if any, stays. */
  async remove(name: string, place: BackupPlace): Promise<void> {
    checkedName(name);
    if (place === "remote") {
      const storage = this.storage();
      return this.exclusive(`${name} is being deleted`, () => storage.remove(name));
    }
    if (place !== "local") throw new TypeError("place must be 'local' or 'remote'");
    const file = this.localFile(name);
    return this.exclusive(`${name} is being deleted`, () => fs.promises.rm(file));
  }

  /**
   * Restores a backup, fetching it first if it is only in the connected
   * storage. The current data is saved as before-restore-* beforehand,
   * with the same passphrase if the restored backup has one.
   */
  async restore(name: string, options: { mode?: "replace" | "merge"; passphrase?: string } = {}): Promise<RestoreResult & { safetyBackup: string }> {
    checkedName(name);
    const mode = options.mode ?? "replace";
    if (mode !== "replace" && mode !== "merge") throw new TypeError("mode must be 'replace' or 'merge'");
    const passphrase = options.passphrase || undefined;
    return this.exclusive(`${name} is being restored`, async () => {
      const file = path.join(this.directory, name);
      if (!fs.existsSync(file)) {
        const storage = this.storage();
        await this.makeDirectory();
        await storage.download(name, file);
      }
      const checked = await verifyBackup(file, { passphrase });
      if (checked.encrypted && !passphrase) throw new TypeError("This backup is encrypted. Enter its passphrase.");
      if (!checked.ok) throw new TypeError(`This backup cannot be restored: ${checked.error}`);
      const safetyBackup = `before-restore-${stamp()}${BACKUP_EXTENSION}`;
      // Encrypted like the backup being restored: someone who encrypts should not find plain copies.
      await this.host.backup(path.join(this.directory, safetyBackup), checked.encrypted ? { passphrase } : {});
      const result = await this.host.restore(file, { mode, passphrase });
      return { ...result, safetyBackup };
    });
  }

  /** Stores an uploaded backup file after checking that it is complete. */
  async receive(name: string, body: Readable): Promise<void> {
    const file = path.join(this.directory, checkedName(name));
    if (fs.existsSync(file)) throw new TypeError(`There is already a backup named ${name}`);
    return this.exclusive(`${name} is being uploaded`, async () => {
      await this.makeDirectory();
      const partial = `${file}.partial`;
      try {
        await pipeline(body, fs.createWriteStream(partial, { mode: 0o600 }));
        // Without its passphrase, an encrypted backup still proves its checksum.
        const checked = await verifyBackup(partial);
        if (!checked.checksumOk) throw new TypeError(`That is not a complete SSDiskDB backup${checked.error ? `: ${checked.error}` : ""}`);
        await fs.promises.rename(partial, file);
      } catch (error) {
        await fs.promises.rm(partial, { force: true });
        throw error;
      }
    });
  }

  /** A backup's content, to send to a browser. */
  async open(name: string, place: BackupPlace): Promise<{ stream: Readable; bytes?: number }> {
    checkedName(name);
    if (place === "remote") {
      const stream = await this.storage().open(name);
      const bytes = Number(stream.headers["content-length"]);
      return { stream, bytes: Number.isFinite(bytes) ? bytes : undefined };
    }
    const file = this.localFile(name);
    return { bytes: (await fs.promises.stat(file)).size, stream: fs.createReadStream(file) };
  }

  /** Runs an action by name, for the dashboard and the CLI. */
  async run(action: unknown, input: any = {}): Promise<unknown> {
    switch (action) {
      case "list": return this.overview();
      case "create": return this.create({ passphrase: input.passphrase, upload: input.upload === true });
      case "upload": return this.upload(input.name);
      case "fetch": return this.fetch(input.name);
      case "delete": return this.remove(input.name, input.place);
      case "restore": return this.restore(input.name, { mode: input.mode, passphrase: input.passphrase });
      case "connect": return this.connectStorage(input.storage);
      case "disconnect": return this.disconnectStorage();
      case "schedule": return this.setSchedule(input.schedule);
      default: throw new TypeError("Unknown backup action");
    }
  }

  private makeDirectory(): Promise<string | undefined> {
    return fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 });
  }

  private localFile(name: string): string {
    const file = path.join(this.directory, checkedName(name));
    if (!fs.existsSync(file)) throw new TypeError(`There is no backup named ${name} on this server`);
    return file;
  }

  private exclusive<T>(task: string, run: () => Promise<T>): Promise<T> {
    if (this.busy) throw new BackupBusyError(this.busy);
    this.busy = task;
    const result = (async () => {
      try { return await run(); } finally { this.busy = undefined; }
    })();
    this.current = result.catch(() => undefined);
    return result;
  }

  // --- schedule ---------------------------------------------------------------

  private lastRun(): number | undefined {
    const value = Number(this.config.getMeta(LAST_RUN_KEY));
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }

  private dueAt(schedule: BackupSchedule): number {
    const last = this.lastRun();
    return last === undefined ? Date.now() : last + schedule.intervalMinutes * MINUTE;
  }

  /** Starts the schedule. A backup that came due while the server was off is taken at once. */
  start(): void {
    this.started = true;
    this.plan();
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.current;
  }

  private plan(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.started || this.fixedSchedule) return;
    const { schedule } = this.settings();
    if (!schedule.enabled) return;
    // Wake at least hourly: a timer cannot hold a month, and the clock may change.
    const wait = Math.min(Math.max(this.dueAt(schedule) - Date.now(), 1_000), 60 * MINUTE);
    this.timer = setTimeout(() => { void this.runSchedule(); }, wait);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async runSchedule(): Promise<void> {
    const { schedule, storage } = this.settings();
    if (schedule.enabled && this.dueAt(schedule) <= Date.now() && !this.busy) {
      this.config.setMeta(LAST_RUN_KEY, String(Date.now()));
      try {
        await this.exclusive("a scheduled backup is being taken", async () => {
          const name = `auto-${stamp()}${BACKUP_EXTENSION}`;
          const result = await this.host.backup(path.join(this.directory, name), { passphrase: process.env.SSDISKDB_BACKUP_PASSPHRASE || undefined });
          const local = (await listBackups(this.directory)).map((file) => path.basename(file.path));
          await this.prune(local, schedule.keep, (old) => fs.promises.rm(path.join(this.directory, old), { force: true }));
          if (schedule.upload && storage) {
            const client = new ObjectStorage(storage);
            await client.upload(result.path, name);
            await this.prune((await client.list()).map((object) => object.name), schedule.keep, (old) => client.remove(old));
          }
        });
        this.lastError = undefined;
      } catch (error: any) {
        this.lastError = error?.message ?? String(error);
        console.error(`[SSDiskDB] Scheduled backup failed: ${this.lastError}`);
      }
    }
    if (this.started) this.plan();
  }

  /** Deletes all but the newest `keep` scheduled backups; their names sort by time. */
  private async prune(names: string[], keep: number, remove: (name: string) => Promise<void>): Promise<void> {
    const scheduled = names.filter((name) => name.startsWith("auto-") && NAME.test(name)).sort().reverse();
    for (const name of scheduled.slice(keep)) await remove(name);
  }
}
