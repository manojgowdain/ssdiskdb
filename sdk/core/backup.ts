/**
 * Backup, restore, verification, export/import and scheduled backups.
 *
 * Consistency: a backup reads the database through ONE LevelDB iterator.
 * LevelDB pins an iterator to the snapshot that existed when it was
 * created, so the backup is a single point in time even while writes
 * continue. Live database files are never copied.
 *
 * Backup file layout (format version 1):
 *
 *   "SSDBBAK1" | u32 BE header length | header JSON
 *   body: NDJSON lines {"k": storageKey, "v": base64(stored record)}
 *         -> gzip (optional) -> AES-256-GCM (optional)
 *   trailer JSON | u32 BE trailer length | "SSDBEND1"
 *
 * The header says how the body was encoded (and holds the KDF salt and IV);
 * the trailer holds the record count, the SHA-256 of the body bytes as
 * stored, and the GCM authentication tag. Derived rows (TTL index, sorted
 * set index) are not stored: restore rebuilds them. Records that have
 * already expired are skipped.
 *
 * Export files are plain JSON Lines meant for people and other tools:
 *   {"type":"hash","key":"user:1","field":"name","value":"Ada","expiresAt":...}
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { Buffer } from "node:buffer";
import { decodeRecord } from "./codec.ts";

const START_MAGIC = Buffer.from("SSDBBAK1", "ascii");
const END_MAGIC = Buffer.from("SSDBEND1", "ascii");
const FORMAT = "ssdiskdb-backup";
const FORMAT_VERSION = 1;
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
export const BACKUP_EXTENSION = ".ssdbak";

export interface BackupOptions {
  /** gzip the body (default true). */
  compress?: boolean;
  /**
   * Encrypt with AES-256-GCM. A string is a passphrase (scrypt-derived key);
   * a 32-byte Buffer is used as the key directly.
   */
  passphrase?: string | Buffer;
}

export interface BackupResult {
  path: string;
  records: number;
  bytes: number;
  createdAt: string;
  compressed: boolean;
  encrypted: boolean;
  sha256: string;
  durationMs: number;
}

export interface VerifyOptions {
  passphrase?: string | Buffer;
}

export interface VerifyResult {
  ok: boolean;
  path: string;
  createdAt?: string;
  records?: number;
  compressed?: boolean;
  encrypted?: boolean;
  /** The body's SHA-256 matches the trailer. */
  checksumOk: boolean;
  /** Every record was decrypted (GCM tag checked), decompressed and parsed. */
  contentVerified: boolean;
  error?: string;
}

export interface RestoreOptions extends VerifyOptions {
  /** "replace" (default) deletes all data first; "merge" overwrites only keys in the backup. */
  mode?: "replace" | "merge";
}

export interface RestoreResult {
  path: string;
  mode: "replace" | "merge";
  restored: number;
  skippedExpired: number;
  durationMs: number;
}

export interface ImportOptions {
  /** "merge" (default) overwrites only imported keys; "replace" deletes all data first. */
  mode?: "replace" | "merge";
}

export interface ExportResult {
  path: string;
  records: number;
  bytes: number;
}

export interface ImportResult {
  path: string;
  imported: number;
  skippedExpired: number;
}

interface EncryptionHeader {
  algorithm: "aes-256-gcm";
  kdf: "scrypt" | "raw";
  salt?: string;
  N?: number;
  r?: number;
  p?: number;
  iv: string;
}

interface BackupHeader {
  format: typeof FORMAT;
  formatVersion: number;
  createdAt: string;
  compression: "gzip" | "none";
  encryption: EncryptionHeader | null;
}

interface BackupTrailer {
  records: number;
  bodyBytes: number;
  sha256: string;
  authTag: string | null;
}

/** A stored record as LevelDB holds it. */
export interface RawRecord {
  key: string;
  raw: Buffer;
}

/** What the backup engine needs from a database. */
export interface BackupHost {
  /** Live data records in key order, read from one LevelDB snapshot. */
  snapshotRecords(): AsyncIterable<RawRecord>;
  /** Writes records (and their derived rows), replacing any current value of those keys. */
  restoreRecords(records: RawRecord[]): Promise<void>;
  /** Deletes every data record (not configuration). */
  clearData(): Promise<void>;
  /** Rejects client writes (after in-flight ones finish) until the returned function is called. */
  beginMaintenance(reason: string): Promise<() => void>;
}

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupFormatError";
  }
}

async function deriveKey(passphrase: string | Buffer, header: EncryptionHeader): Promise<Buffer> {
  if (Buffer.isBuffer(passphrase)) {
    if (passphrase.length !== 32) throw new RangeError("A Buffer backup key must be exactly 32 bytes");
    if (header.kdf !== "raw") throw new BackupFormatError("This backup was encrypted with a passphrase, not a raw key");
    return passphrase;
  }
  if (typeof passphrase !== "string" || passphrase.length === 0) throw new TypeError("Backup passphrase must be a non-empty string");
  if (header.kdf !== "scrypt" || !header.salt) throw new BackupFormatError("This backup was encrypted with a raw key, not a passphrase");
  const { N = SCRYPT.N, r = SCRYPT.r, p = SCRYPT.p } = header;
  if (![N, r, p].every(Number.isSafeInteger) || N > 1 << 20 || r > 32 || p > 16) throw new BackupFormatError("Backup key derivation parameters are out of range");
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase, Buffer.from(header.salt!, "base64"), 32, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Splits a byte stream into lines and calls `onLine` for each non-empty one. */
function lineSink(onLine: (line: string) => Promise<void> | void): Writable {
  let pending = "";
  return new Writable({
    async write(chunk: Buffer, _encoding, callback) {
      try {
        pending += chunk.toString("utf8");
        let newline: number;
        while ((newline = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (line.length > 0) await onLine(line);
        }
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    async final(callback) {
      try {
        if (pending.length > 0) await onLine(pending);
        callback();
      } catch (error) {
        callback(error as Error);
      }
    }
  });
}

/** Counts and hashes the bytes passing through. */
function digestTap(hash: crypto.Hash, counter: { bytes: number }): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      counter.bytes += chunk.length;
      callback(null, chunk);
    }
  });
}

async function fsyncFile(file: string): Promise<void> {
  const handle = await fs.promises.open(file, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function fsyncDirectory(directory: string): Promise<void> {
  // Makes the rename durable on POSIX; directories cannot be opened on Windows.
  try {
    const handle = await fs.promises.open(directory, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  } catch { /* best effort */ }
}

/** Writes a consistent backup of `host` to `file` (atomically: temp file, fsync, rename). */
export async function createBackup(host: BackupHost, file: string, options: BackupOptions = {}): Promise<BackupResult> {
  if (typeof file !== "string" || file.length === 0) throw new TypeError("Backup path must be a non-empty string");
  const started = Date.now();
  const compress = options.compress !== false;
  let encryption: EncryptionHeader | null = null;
  let key: Buffer | undefined;
  if (options.passphrase !== undefined) {
    const iv = crypto.randomBytes(12);
    encryption = Buffer.isBuffer(options.passphrase)
      ? { algorithm: "aes-256-gcm", kdf: "raw", iv: iv.toString("base64") }
      : { algorithm: "aes-256-gcm", kdf: "scrypt", salt: crypto.randomBytes(16).toString("base64"), ...SCRYPT, iv: iv.toString("base64") };
    key = await deriveKey(options.passphrase, encryption);
  }
  const createdAt = new Date().toISOString();
  const header: BackupHeader = { format: FORMAT, formatVersion: FORMAT_VERSION, createdAt, compression: compress ? "gzip" : "none", encryption };
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(headerBytes.length);

  const resolved = path.resolve(file);
  await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
  const partial = `${resolved}.partial-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  let records = 0;
  try {
    await fs.promises.writeFile(partial, Buffer.concat([START_MAGIC, lengthBytes, headerBytes]));
    const lines = Readable.from((async function* () {
      for await (const record of host.snapshotRecords()) {
        records++;
        yield `${JSON.stringify({ k: record.key, v: record.raw.toString("base64") })}\n`;
      }
    })());
    const hash = crypto.createHash("sha256");
    const counter = { bytes: 0 };
    const cipher = key ? crypto.createCipheriv("aes-256-gcm", key, Buffer.from(encryption!.iv, "base64")) : undefined;
    const stages: NodeJS.ReadWriteStream[] = [];
    if (compress) stages.push(zlib.createGzip());
    if (cipher) stages.push(cipher);
    await pipeline([lines, ...stages, digestTap(hash, counter), fs.createWriteStream(partial, { flags: "a" })] as any);
    const sha256 = hash.digest("hex");
    const trailer: BackupTrailer = { records, bodyBytes: counter.bytes, sha256, authTag: cipher ? cipher.getAuthTag().toString("base64") : null };
    const trailerBytes = Buffer.from(JSON.stringify(trailer), "utf8");
    const trailerLength = Buffer.alloc(4);
    trailerLength.writeUInt32BE(trailerBytes.length);
    await fs.promises.appendFile(partial, Buffer.concat([trailerBytes, trailerLength, END_MAGIC]));
    await fsyncFile(partial);
    await fs.promises.rename(partial, resolved);
    await fsyncDirectory(path.dirname(resolved));
    const { size } = await fs.promises.stat(resolved);
    return { path: resolved, records, bytes: size, createdAt, compressed: compress, encrypted: Boolean(key), sha256, durationMs: Date.now() - started };
  } catch (error) {
    await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}

interface OpenedBackup {
  header: BackupHeader;
  trailer: BackupTrailer;
  bodyStart: number;
  bodyEnd: number;
}

async function openBackup(file: string): Promise<OpenedBackup> {
  const handle = await fs.promises.open(file, "r");
  try {
    const { size } = await handle.stat();
    const read = async (position: number, length: number): Promise<Buffer> => {
      if (position < 0 || length < 0 || position + length > size) throw new BackupFormatError("Backup file is truncated");
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, position);
      return buffer;
    };
    if (size < START_MAGIC.length + 4 + END_MAGIC.length + 4) throw new BackupFormatError("Not an SSDiskDB backup (file too small)");
    if (!(await read(0, 8)).equals(START_MAGIC)) throw new BackupFormatError("Not an SSDiskDB backup (bad magic)");
    if (!(await read(size - 8, 8)).equals(END_MAGIC)) throw new BackupFormatError("Backup file is truncated (no end marker)");
    const headerLength = (await read(8, 4)).readUInt32BE(0);
    const header = JSON.parse((await read(12, headerLength)).toString("utf8")) as BackupHeader;
    const trailerLength = (await read(size - 12, 4)).readUInt32BE(0);
    const trailerStart = size - 12 - trailerLength;
    const trailer = JSON.parse((await read(trailerStart, trailerLength)).toString("utf8")) as BackupTrailer;
    if (header.format !== FORMAT) throw new BackupFormatError("Not an SSDiskDB backup (unknown format)");
    if (header.formatVersion !== FORMAT_VERSION) throw new BackupFormatError(`Unsupported backup format version ${header.formatVersion}`);
    const bodyStart = 12 + headerLength;
    if (trailerStart < bodyStart || trailerStart - bodyStart !== trailer.bodyBytes) throw new BackupFormatError("Backup body length does not match its trailer");
    return { header, trailer, bodyStart, bodyEnd: trailerStart };
  } catch (error) {
    if (error instanceof SyntaxError) throw new BackupFormatError("Backup header or trailer is not valid JSON");
    throw error;
  } finally {
    await handle.close();
  }
}

function bodyStream(file: string, opened: OpenedBackup): Readable {
  return opened.bodyEnd > opened.bodyStart
    ? fs.createReadStream(file, { start: opened.bodyStart, end: opened.bodyEnd - 1 })
    : Readable.from([]);
}

async function checksum(file: string, opened: OpenedBackup): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of bodyStream(file, opened)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Streams the decoded records of a backup to `onRecord`; throws on any integrity failure. */
async function readRecords(file: string, opened: OpenedBackup, passphrase: string | Buffer | undefined, onRecord: (record: RawRecord) => Promise<void> | void): Promise<number> {
  const stages: NodeJS.ReadWriteStream[] = [];
  if (opened.header.encryption) {
    if (passphrase === undefined) throw new BackupFormatError("This backup is encrypted; a passphrase is required");
    const keyBytes = await deriveKey(passphrase, opened.header.encryption);
    const decipher = crypto.createDecipheriv("aes-256-gcm", keyBytes, Buffer.from(opened.header.encryption.iv, "base64"));
    if (!opened.trailer.authTag) throw new BackupFormatError("Encrypted backup has no authentication tag");
    decipher.setAuthTag(Buffer.from(opened.trailer.authTag, "base64"));
    stages.push(decipher);
  }
  if (opened.header.compression === "gzip") stages.push(zlib.createGunzip());
  let count = 0;
  try {
    await pipeline([bodyStream(file, opened), ...stages, lineSink(async (line) => {
      let parsed: any;
      try { parsed = JSON.parse(line); } catch { throw new BackupFormatError(`Backup record ${count + 1} is not valid JSON`); }
      if (typeof parsed?.k !== "string" || typeof parsed?.v !== "string") throw new BackupFormatError(`Backup record ${count + 1} is malformed`);
      count++;
      await onRecord({ key: parsed.k, raw: Buffer.from(parsed.v, "base64") });
    })] as any);
  } catch (error: any) {
    if (error instanceof BackupFormatError) throw error;
    if (/unable to authenticate|auth/i.test(String(error?.message))) {
      throw new BackupFormatError("Backup could not be decrypted: wrong passphrase or the file was modified");
    }
    if (error?.code === "Z_DATA_ERROR" || error?.code === "Z_BUF_ERROR") throw new BackupFormatError("Backup body is not valid gzip data (corrupt file?)");
    throw error;
  }
  if (count !== opened.trailer.records) throw new BackupFormatError(`Backup holds ${count} records; its trailer says ${opened.trailer.records}`);
  return count;
}

/**
 * Checks a backup file. Without a passphrase an encrypted backup can only be
 * checked against its SHA-256 (contentVerified stays false).
 */
export async function verifyBackup(file: string, options: VerifyOptions = {}): Promise<VerifyResult> {
  const resolved = path.resolve(file);
  let opened: OpenedBackup;
  try {
    opened = await openBackup(resolved);
  } catch (error: any) {
    return { ok: false, path: resolved, checksumOk: false, contentVerified: false, error: error?.message ?? String(error) };
  }
  const base = {
    path: resolved,
    createdAt: opened.header.createdAt,
    records: opened.trailer.records,
    compressed: opened.header.compression === "gzip",
    encrypted: Boolean(opened.header.encryption)
  };
  const checksumOk = (await checksum(resolved, opened)) === opened.trailer.sha256;
  if (!checksumOk) return { ...base, ok: false, checksumOk, contentVerified: false, error: "Checksum mismatch: the backup file is corrupt or was modified" };
  if (opened.header.encryption && options.passphrase === undefined) {
    return { ...base, ok: true, checksumOk, contentVerified: false };
  }
  try {
    await readRecords(resolved, opened, options.passphrase, (record) => { decodeRecord(record.raw); });
    return { ...base, ok: true, checksumOk, contentVerified: true };
  } catch (error: any) {
    return { ...base, ok: false, checksumOk, contentVerified: false, error: error?.message ?? String(error) };
  }
}

const RESTORE_CHUNK = 1000;

/**
 * Restores a backup. The whole file is verified first (checksum, GCM tag,
 * record count), so a damaged or wrongly-keyed backup never touches data.
 * Client writes are rejected while the restore runs.
 */
export async function restoreBackup(host: BackupHost, file: string, options: RestoreOptions = {}): Promise<RestoreResult> {
  const started = Date.now();
  const mode = options.mode ?? "replace";
  if (mode !== "replace" && mode !== "merge") throw new RangeError("Restore mode must be 'replace' or 'merge'");
  const resolved = path.resolve(file);
  const verified = await verifyBackup(resolved, options);
  if (!verified.ok) throw new BackupFormatError(`Backup verification failed: ${verified.error}`);
  if (!verified.contentVerified) throw new BackupFormatError("This backup is encrypted; a passphrase is required");
  const opened = await openBackup(resolved);
  const end = await host.beginMaintenance("restoring a backup");
  let restored = 0;
  let skippedExpired = 0;
  try {
    if (mode === "replace") await host.clearData();
    let chunk: RawRecord[] = [];
    const flushChunk = async () => {
      if (chunk.length === 0) return;
      const current = chunk;
      chunk = [];
      await host.restoreRecords(current);
    };
    const now = Date.now();
    await readRecords(resolved, opened, options.passphrase, async (record) => {
      const { expiresAt } = decodeRecord(record.raw);
      if (expiresAt !== undefined && expiresAt <= now) {
        skippedExpired++;
        return;
      }
      chunk.push(record);
      restored++;
      if (chunk.length >= RESTORE_CHUNK) await flushChunk();
    });
    await flushChunk();
  } finally {
    end();
  }
  return { path: resolved, mode, restored, skippedExpired, durationMs: Date.now() - started };
}

/** Converts one stored record to an export line, or undefined to skip it. */
export type ExportEncoder = (record: RawRecord) => Record<string, unknown> | undefined;
/** Converts one export line back to a stored record. */
export type ImportDecoder = (line: Record<string, unknown>, lineNumber: number) => RawRecord;

/** Writes every live record as one JSON object per line (atomically). */
export async function exportData(host: BackupHost, file: string, encode: ExportEncoder): Promise<ExportResult> {
  const resolved = path.resolve(file);
  await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
  const partial = `${resolved}.partial-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  let records = 0;
  try {
    await pipeline(Readable.from((async function* () {
      for await (const record of host.snapshotRecords()) {
        const line = encode(record);
        if (!line) continue;
        records++;
        yield `${JSON.stringify(line)}\n`;
      }
    })()), fs.createWriteStream(partial));
    await fsyncFile(partial);
    await fs.promises.rename(partial, resolved);
    const { size } = await fs.promises.stat(resolved);
    return { path: resolved, records, bytes: size };
  } catch (error) {
    await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Imports an export file. Every line is parsed and validated before any data
 * changes; then records are written in chunks.
 */
export async function importData(host: BackupHost, file: string, decode: ImportDecoder, options: ImportOptions = {}): Promise<ImportResult> {
  const mode = options.mode ?? "merge";
  if (mode !== "replace" && mode !== "merge") throw new RangeError("Import mode must be 'replace' or 'merge'");
  const resolved = path.resolve(file);
  const parseFile = async (onRecord: (record: RawRecord) => Promise<void> | void) => {
    let lineNumber = 0;
    await pipeline(fs.createReadStream(resolved), lineSink(async (line) => {
      lineNumber++;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { throw new BackupFormatError(`Line ${lineNumber} is not valid JSON`); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new BackupFormatError(`Line ${lineNumber} must be a JSON object`);
      await onRecord(decode(parsed as Record<string, unknown>, lineNumber));
    }));
  };
  await parseFile(() => undefined);
  const end = await host.beginMaintenance("importing data");
  let imported = 0;
  let skippedExpired = 0;
  try {
    if (mode === "replace") await host.clearData();
    let chunk: RawRecord[] = [];
    const now = Date.now();
    await parseFile(async (record) => {
      const { expiresAt } = decodeRecord(record.raw);
      if (expiresAt !== undefined && expiresAt <= now) {
        skippedExpired++;
        return;
      }
      chunk.push(record);
      imported++;
      if (chunk.length >= RESTORE_CHUNK) {
        const current = chunk;
        chunk = [];
        await host.restoreRecords(current);
      }
    });
    if (chunk.length > 0) await host.restoreRecords(chunk);
  } finally {
    end();
  }
  return { path: resolved, imported, skippedExpired };
}

export interface BackupFileInfo {
  path: string;
  createdAt?: string;
  bytes: number;
  records?: number;
  encrypted?: boolean;
  error?: string;
}

/** Backups in `directory` (files ending in .ssdbak), newest first. */
export async function listBackups(directory: string): Promise<BackupFileInfo[]> {
  const resolved = path.resolve(directory);
  let names: string[];
  try {
    names = await fs.promises.readdir(resolved);
  } catch (error: any) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const list: BackupFileInfo[] = [];
  for (const name of names.filter((entry) => entry.endsWith(BACKUP_EXTENSION))) {
    const file = path.join(resolved, name);
    const { size, mtimeMs } = await fs.promises.stat(file);
    try {
      const opened = await openBackup(file);
      list.push({ path: file, createdAt: opened.header.createdAt, bytes: size, records: opened.trailer.records, encrypted: Boolean(opened.header.encryption) });
    } catch (error: any) {
      list.push({ path: file, createdAt: new Date(mtimeMs).toISOString(), bytes: size, error: error?.message ?? String(error) });
    }
  }
  return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export interface RetentionPolicy {
  /** Keep at most this many backups (newest first). */
  count?: number;
  /** Delete backups older than this many milliseconds. */
  maxAgeMs?: number;
}

/**
 * Deletes backups in `directory` beyond the retention policy. `keep` is never
 * deleted (the backup just written). Files that fail to parse are left alone.
 */
export async function pruneBackups(directory: string, policy: RetentionPolicy, keep?: string): Promise<string[]> {
  const backups = (await listBackups(directory)).filter((backup) => !backup.error);
  const now = Date.now();
  const removed: string[] = [];
  backups.forEach((backup, index) => {
    if (keep && path.resolve(backup.path) === path.resolve(keep)) return;
    const tooMany = policy.count !== undefined && index >= policy.count;
    const tooOld = policy.maxAgeMs !== undefined && backup.createdAt !== undefined && now - Date.parse(backup.createdAt) > policy.maxAgeMs;
    if (tooMany || tooOld) removed.push(backup.path);
  });
  for (const file of removed) await fs.promises.rm(file, { force: true });
  return removed;
}

export interface BackupScheduleOptions extends BackupOptions {
  /** Folder that holds the scheduled backups. */
  directory: string;
  /** Milliseconds between backups (minimum 1000). */
  intervalMs: number;
  retain?: RetentionPolicy;
  /** Called when a scheduled backup fails (default: console.error). */
  onError?: (error: Error) => void;
  /** Called after each successful backup. */
  onBackup?: (result: BackupResult) => void;
}

export interface BackupScheduleStatus {
  directory: string;
  intervalMs: number;
  running: boolean;
  lastBackup?: BackupResult;
  lastError?: string;
  lastRunAt?: string;
}

/** The file name of a scheduled backup taken at `date`. */
export function scheduledBackupName(date = new Date()): string {
  return `ssdiskdb-${date.toISOString().replace(/[-:]/g, "").replace(".", "")}${BACKUP_EXTENSION}`;
}

/**
 * Takes a backup every `intervalMs` (never two at once) and applies the
 * retention policy after each success. The timer does not keep Node alive.
 */
export class BackupScheduler {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;
  private state: BackupScheduleStatus;

  constructor(private host: BackupHost, private options: BackupScheduleOptions) {
    if (!options || typeof options.directory !== "string" || options.directory.length === 0) throw new TypeError("backup.directory is required");
    if (!Number.isFinite(options.intervalMs) || options.intervalMs < 1000) throw new RangeError("backup.intervalMs must be at least 1000");
    if (options.retain?.count !== undefined && (!Number.isSafeInteger(options.retain.count) || options.retain.count < 1)) {
      throw new RangeError("backup.retain.count must be a positive integer");
    }
    this.state = { directory: path.resolve(options.directory), intervalMs: options.intervalMs, running: false };
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.schedule();
  }

  /** Takes a backup now (waits for one already running). */
  async runNow(): Promise<BackupResult | undefined> {
    if (this.running) await this.running;
    let result: BackupResult | undefined;
    this.running = (async () => {
      this.state.running = true;
      this.state.lastRunAt = new Date().toISOString();
      try {
        const file = path.join(this.state.directory, scheduledBackupName());
        result = await createBackup(this.host, file, this.options);
        this.state.lastBackup = result;
        this.state.lastError = undefined;
        if (this.options.retain) await pruneBackups(this.state.directory, this.options.retain, result.path);
        this.options.onBackup?.(result);
      } catch (error: any) {
        this.state.lastError = error?.message ?? String(error);
        (this.options.onError ?? ((e: Error) => console.error(`[SSDiskDB] Scheduled backup failed: ${e.message}`)))(error);
      } finally {
        this.state.running = false;
      }
    })();
    try {
      await this.running;
    } finally {
      this.running = undefined;
    }
    return result;
  }

  status(): BackupScheduleStatus {
    return { ...this.state };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private schedule(): void {
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.timer = undefined;
      this.runNow().finally(() => this.schedule());
    }, this.options.intervalMs);
    (timer as { unref?: () => void }).unref?.();
    this.timer = timer;
  }
}
