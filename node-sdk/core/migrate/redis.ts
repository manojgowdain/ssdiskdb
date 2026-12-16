/**
 * Redis -> SSDiskDB data migration, verification and command analysis.
 *
 * Supported Redis types: string, hash, list, set, zset. Anything else
 * (streams, module types such as ReJSON-RL, ...) is never dropped silently:
 * it is reported as unsupported with its key.
 *
 * Consistency: the source is read with SCAN while it may still be changing,
 * so a migration is not a point-in-time snapshot. Stop writes to the source
 * (or accept that later changes are not copied) and run verification after.
 *
 * TTLs: the source's remaining TTL is turned into an absolute expiry time
 * when the key is read and re-applied when it is written, so keys expire at
 * the same moment (within the read-to-write delay). A key that expires
 * during migration is counted as expired, not as failed.
 */
import { Buffer } from "node:buffer";
import { RespClient, RespReply, RespReplyError, redactUrl } from "../resp/client.ts";
import { decodeArg, isSupportedCommand } from "../resp/commands.ts";

export type RedisType = "string" | "hash" | "list" | "set" | "zset";
const SUPPORTED_TYPES = new Set<string>(["string", "hash", "list", "set", "zset"]);

/** Where migrated data is written (and read back for verification). */
export interface MigrationTarget {
  readonly description: string;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  writeString(key: string, value: Buffer, ttlMs?: number): Promise<void>;
  writeHash(key: string, entries: Array<[string, Buffer]>, ttlMs?: number): Promise<void>;
  writeList(key: string, items: Buffer[], ttlMs?: number): Promise<void>;
  writeSet(key: string, members: Buffer[], ttlMs?: number): Promise<void>;
  writeZset(key: string, entries: Array<[string, number]>, ttlMs?: number): Promise<void>;
  type(key: string): Promise<string>;
  pttl(key: string): Promise<number>;
  readString(key: string): Promise<Buffer | undefined>;
  readHash(key: string): Promise<Map<string, Buffer>>;
  readList(key: string): Promise<Buffer[]>;
  readSet(key: string): Promise<Buffer[]>;
  readZset(key: string): Promise<Map<string, number>>;
  count(): Promise<number>;
  close(): Promise<void>;
}

export type ConflictPolicy = "skip" | "overwrite" | "fail";

export interface MigrationOptions {
  /** Only keys matching this glob (Redis SCAN MATCH). */
  match?: string;
  /** Keys per SCAN batch (default 500). */
  batchSize?: number;
  /** Read and classify everything, write nothing. */
  dryRun?: boolean;
  /** What to do when the key already exists in the target (default "skip"). */
  onConflict?: ConflictPolicy;
  /** Attempts per key after the first failure (default 3). */
  retries?: number;
  /** Keys migrated in parallel (default 8). */
  concurrency?: number;
  /** Called after every batch. */
  onProgress?: (progress: MigrationTotals) => void;
  /** Most items listed per report section (counts stay exact; default 1000). */
  maxReportItems?: number;
}

export interface MigrationTotals {
  scanned: number;
  migrated: number;
  skippedExisting: number;
  expired: number;
  vanished: number;
  failed: number;
  unsupported: number;
}

export interface MigrationReport {
  source: string;
  target: string;
  dryRun: boolean;
  onConflict: ConflictPolicy;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  totals: MigrationTotals;
  /** Migrated (or, in a dry run, migratable) keys per Redis type. */
  byType: Record<string, number>;
  unsupported: Array<{ key: string; type: string }>;
  failed: Array<{ key: string; type?: string; error: string; attempts: number }>;
  skippedExisting: string[];
  /** True when onConflict "fail" stopped the migration. */
  aborted: boolean;
}

/** A key as people read it: UTF-8 text, or base64 for binary keys. */
function printable(key: string | Buffer): string {
  return typeof key === "string" ? key : `base64:${key.toString("base64")}`;
}

function bytes(reply: RespReply): Buffer {
  if (Buffer.isBuffer(reply)) return reply;
  if (reply === null || reply === undefined) return Buffer.alloc(0);
  return Buffer.from(String(reply));
}

function asString(reply: RespReply): string {
  return Buffer.isBuffer(reply) ? reply.toString("utf8") : String(reply);
}

function score(reply: RespReply): number {
  const textValue = asString(reply).toLowerCase();
  const value = textValue === "inf" || textValue === "+inf" ? Infinity : textValue === "-inf" ? -Infinity : Number(textValue);
  if (!Number.isFinite(value)) throw new Error(`sorted-set score ${textValue} is not finite; SSDiskDB scores must be finite numbers`);
  return value;
}

/** UTF-8 text for keys, fields and members; binary ones cannot be stored. */
function utf8Name(value: Buffer, what: string): string {
  const decoded = decodeArg(value);
  if (typeof decoded !== "string") throw new Error(`binary (non UTF-8) ${what} is not supported by SSDiskDB`);
  return decoded;
}

/** Reads keys and values from a Redis server. */
export class RedisSource {
  constructor(readonly client: RespClient) {}

  get description(): string {
    return redactUrl(this.client.url);
  }

  async scan(cursor: string, match: string | undefined, count: number): Promise<[string, Buffer[]]> {
    const args: Array<string | number> = ["SCAN", cursor, "COUNT", count];
    if (match) args.push("MATCH", match);
    const reply = await this.client.call(...args) as RespReply[];
    return [asString(reply[0]), (reply[1] as RespReply[]).map(bytes)];
  }

  async typesAndTtls(keys: Buffer[]): Promise<Array<{ type: string; pttl: number }>> {
    const replies = await this.client.pipeline(keys.flatMap((key) => [["TYPE", key], ["PTTL", key]]));
    return keys.map((_, index) => {
      const type = replies[index * 2];
      const pttl = replies[index * 2 + 1];
      if (type instanceof RespReplyError) throw type;
      if (pttl instanceof RespReplyError) throw pttl;
      return { type: asString(type), pttl: Number(pttl) };
    });
  }

  async readString(key: Buffer): Promise<Buffer | undefined> {
    const reply = await this.client.call("GET", key);
    return reply === null ? undefined : bytes(reply);
  }

  private async scanCollection(command: "HSCAN" | "SSCAN", key: Buffer): Promise<Buffer[]> {
    const items: Buffer[] = [];
    let cursor = "0";
    do {
      const reply = await this.client.call(command, key, cursor, "COUNT", 1000) as RespReply[];
      cursor = asString(reply[0]);
      for (const item of reply[1] as RespReply[]) items.push(bytes(item));
    } while (cursor !== "0");
    return items;
  }

  async readHash(key: Buffer): Promise<Array<[Buffer, Buffer]>> {
    const flat = await this.scanCollection("HSCAN", key);
    const seen = new Map<string, [Buffer, Buffer]>();
    for (let i = 0; i < flat.length; i += 2) seen.set(flat[i].toString("base64"), [flat[i], flat[i + 1]]);
    return [...seen.values()];
  }

  async readSet(key: Buffer): Promise<Buffer[]> {
    const seen = new Map<string, Buffer>();
    for (const member of await this.scanCollection("SSCAN", key)) seen.set(member.toString("base64"), member);
    return [...seen.values()];
  }

  async readList(key: Buffer): Promise<Buffer[]> {
    const items: Buffer[] = [];
    const page = 1000;
    for (let start = 0; ; start += page) {
      const reply = await this.client.call("LRANGE", key, start, start + page - 1) as RespReply[];
      for (const item of reply) items.push(bytes(item));
      if (reply.length < page) return items;
    }
  }

  async readZset(key: Buffer): Promise<Array<[Buffer, number]>> {
    const entries: Array<[Buffer, number]> = [];
    const page = 1000;
    for (let start = 0; ; start += page) {
      const reply = await this.client.call("ZRANGE", key, start, start + page - 1, "WITHSCORES") as RespReply[];
      for (let i = 0; i < reply.length; i += 2) entries.push([bytes(reply[i]), score(reply[i + 1])]);
      if (reply.length < page * 2) return entries;
    }
  }
}

class MigrationAbort extends Error {}

/** Runs `tasks` with at most `limit` in flight. */
async function pool<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  });
  await Promise.all(workers);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Copies every supported key from `source` to `target`; see the module comment. */
export async function migrateRedis(source: RedisSource, target: MigrationTarget, options: MigrationOptions = {}): Promise<MigrationReport> {
  const batchSize = options.batchSize ?? 500;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) throw new RangeError("batchSize must be an integer from 1 to 10000");
  const retries = options.retries ?? 3;
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 20) throw new RangeError("retries must be an integer from 0 to 20");
  const onConflict = options.onConflict ?? "skip";
  if (!["skip", "overwrite", "fail"].includes(onConflict)) throw new RangeError("onConflict must be skip, overwrite or fail");
  const maxItems = options.maxReportItems ?? 1000;
  const started = Date.now();
  const report: MigrationReport = {
    source: source.description,
    target: target.description,
    dryRun: Boolean(options.dryRun),
    onConflict,
    startedAt: new Date(started).toISOString(),
    finishedAt: "",
    durationMs: 0,
    totals: { scanned: 0, migrated: 0, skippedExisting: 0, expired: 0, vanished: 0, failed: 0, unsupported: 0 },
    byType: {},
    unsupported: [],
    failed: [],
    skippedExisting: [],
    aborted: false
  };
  const push = <T>(list: T[], item: T) => { if (list.length < maxItems) list.push(item); };

  const migrateKey = async (rawKey: Buffer, type: string, pttl: number): Promise<void> => {
    const shown = printable(decodeArg(rawKey));
    if (pttl === -2 || type === "none") {
      report.totals.vanished++;
      return;
    }
    if (!SUPPORTED_TYPES.has(type)) {
      report.totals.unsupported++;
      push(report.unsupported, { key: shown, type });
      return;
    }
    const expiresAt = pttl > 0 ? Date.now() + pttl : undefined;
    let attempts = 0;
    for (;;) {
      attempts++;
      try {
        const key = utf8Name(rawKey, "key");
        if (await target.exists(key)) {
          if (onConflict === "fail") throw new MigrationAbort(`Key ${shown} already exists in the target (onConflict: fail)`);
          if (onConflict === "skip") {
            report.totals.skippedExisting++;
            push(report.skippedExisting, shown);
            return;
          }
        }
        const value = await readValue(source, rawKey, type as RedisType);
        if (value === undefined) {
          report.totals.vanished++;
          return;
        }
        const ttl = expiresAt === undefined ? undefined : expiresAt - Date.now();
        if (ttl !== undefined && ttl <= 0) {
          report.totals.expired++;
          return;
        }
        if (!options.dryRun) {
          if (onConflict === "overwrite") await target.delete(key);
          await writeValue(target, key, type as RedisType, value, ttl);
        }
        report.totals.migrated++;
        report.byType[type] = (report.byType[type] ?? 0) + 1;
        return;
      } catch (error: any) {
        if (error instanceof MigrationAbort) throw error;
        const permanent = /not supported by SSDiskDB|not finite|WRONGTYPE/.test(String(error?.message));
        if (permanent || attempts > retries) {
          report.totals.failed++;
          push(report.failed, { key: shown, type, error: String(error?.message ?? error), attempts });
          return;
        }
        await sleep(100 * 2 ** (attempts - 1));
        await source.client.ensureConnected().catch(() => undefined);
      }
    }
  };

  try {
    let cursor = "0";
    do {
      const [next, keys] = await withRetries(retries, () => source.scan(cursor, options.match, batchSize), source);
      cursor = next;
      if (keys.length === 0) continue;
      report.totals.scanned += keys.length;
      const meta = await withRetries(retries, () => source.typesAndTtls(keys), source);
      await pool(keys.map((key, index) => ({ key, ...meta[index] })), options.concurrency ?? 8, ({ key, type, pttl }) => migrateKey(key, type, pttl));
      options.onProgress?.({ ...report.totals });
    } while (cursor !== "0");
  } catch (error) {
    if (!(error instanceof MigrationAbort)) throw error;
    report.aborted = true;
    report.failed.push({ key: "", error: error.message, attempts: 1 });
  }
  report.finishedAt = new Date().toISOString();
  report.durationMs = Date.now() - started;
  return report;
}

async function withRetries<T>(retries: number, run: () => Promise<T>, source: RedisSource): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= retries) throw error;
      await sleep(100 * 2 ** attempt);
      await source.client.ensureConnected().catch(() => undefined);
    }
  }
}

type Value =
  | { type: "string"; value: Buffer }
  | { type: "hash"; entries: Array<[string, Buffer]> }
  | { type: "list"; items: Buffer[] }
  | { type: "set"; members: Buffer[] }
  | { type: "zset"; entries: Array<[string, number]> };

async function readValue(source: RedisSource, key: Buffer, type: RedisType): Promise<Value | undefined> {
  switch (type) {
    case "string": {
      const value = await source.readString(key);
      return value === undefined ? undefined : { type, value };
    }
    case "hash": {
      const entries = await source.readHash(key);
      return entries.length === 0 ? undefined : { type, entries: entries.map(([field, value]) => [utf8Name(field, "hash field"), value]) };
    }
    case "list": {
      const items = await source.readList(key);
      return items.length === 0 ? undefined : { type, items };
    }
    case "set": {
      const members = await source.readSet(key);
      return members.length === 0 ? undefined : { type, members };
    }
    case "zset": {
      const entries = await source.readZset(key);
      return entries.length === 0 ? undefined : { type, entries: entries.map(([member, value]) => [utf8Name(member, "sorted-set member"), value]) };
    }
  }
}

async function writeValue(target: MigrationTarget, key: string, type: RedisType, value: Value, ttl?: number): Promise<void> {
  if (value.type === "string") return target.writeString(key, value.value, ttl);
  if (value.type === "hash") return target.writeHash(key, value.entries, ttl);
  if (value.type === "list") return target.writeList(key, value.items, ttl);
  if (value.type === "set") return target.writeSet(key, value.members, ttl);
  return target.writeZset(key, value.entries, ttl);
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface VerificationOptions {
  match?: string;
  batchSize?: number;
  /** Largest allowed difference between source and target expiry times (default 5000 ms). */
  ttlToleranceMs?: number;
  maxReportItems?: number;
}

export interface VerificationReport {
  source: string;
  target: string;
  ok: boolean;
  sourceKeys: number;
  targetKeys: number;
  checked: number;
  matched: number;
  missing: string[];
  typeMismatch: Array<{ key: string; source: string; target: string }>;
  valueMismatch: Array<{ key: string; type: string; detail: string }>;
  ttlMismatch: Array<{ key: string; sourceTtlMs: number; targetTtlMs: number }>;
  unsupported: Array<{ key: string; type: string }>;
  /** Exact counts behind the (capped) lists above. */
  counts: { missing: number; typeMismatch: number; valueMismatch: number; ttlMismatch: number; unsupported: number };
}

function sameBytes(a: Buffer[], b: Buffer[]): boolean {
  return a.length === b.length && a.every((item, index) => item.equals(b[index]));
}

function sortedBytes(items: Buffer[]): Buffer[] {
  return [...items].sort(Buffer.compare);
}

/** Compares every supported source key with the target: presence, type, content and expiry. */
export async function verifyRedisMigration(source: RedisSource, target: MigrationTarget, options: VerificationOptions = {}): Promise<VerificationReport> {
  const tolerance = options.ttlToleranceMs ?? 5000;
  const maxItems = options.maxReportItems ?? 1000;
  const report: VerificationReport = {
    source: source.description, target: target.description, ok: false, sourceKeys: 0, targetKeys: 0, checked: 0, matched: 0,
    missing: [], typeMismatch: [], valueMismatch: [], ttlMismatch: [], unsupported: [],
    counts: { missing: 0, typeMismatch: 0, valueMismatch: 0, ttlMismatch: 0, unsupported: 0 }
  };
  const note = <T>(list: T[], item: T, counter: keyof VerificationReport["counts"]) => {
    report.counts[counter]++;
    if (list.length < maxItems) list.push(item);
  };
  let cursor = "0";
  do {
    const [next, keys] = await source.scan(cursor, options.match, options.batchSize ?? 500);
    cursor = next;
    if (keys.length === 0) continue;
    const meta = await source.typesAndTtls(keys);
    for (let i = 0; i < keys.length; i++) {
      const { type, pttl } = meta[i];
      if (type === "none") continue;
      report.sourceKeys++;
      const decoded = decodeArg(keys[i]);
      const shown = printable(decoded);
      if (!SUPPORTED_TYPES.has(type)) {
        note(report.unsupported, { key: shown, type }, "unsupported");
        continue;
      }
      if (typeof decoded !== "string") {
        note(report.missing, shown, "missing");
        continue;
      }
      report.checked++;
      const targetType = await target.type(decoded);
      if (targetType === "none") {
        note(report.missing, shown, "missing");
        continue;
      }
      if (targetType !== type) {
        note(report.typeMismatch, { key: shown, source: type, target: targetType }, "typeMismatch");
        continue;
      }
      const detail = await compareValue(source, target, keys[i], decoded, type as RedisType);
      if (detail) {
        note(report.valueMismatch, { key: shown, type, detail }, "valueMismatch");
        continue;
      }
      const targetTtl = await target.pttl(decoded);
      const sourceHasTtl = pttl > 0;
      const targetHasTtl = targetTtl > 0;
      if (sourceHasTtl !== targetHasTtl || (sourceHasTtl && Math.abs(pttl - targetTtl) > tolerance)) {
        note(report.ttlMismatch, { key: shown, sourceTtlMs: pttl, targetTtlMs: targetTtl }, "ttlMismatch");
        continue;
      }
      report.matched++;
    }
  } while (cursor !== "0");
  report.targetKeys = await target.count();
  const counts = report.counts;
  report.ok = counts.missing + counts.typeMismatch + counts.valueMismatch + counts.ttlMismatch === 0;
  return report;
}

async function compareValue(source: RedisSource, target: MigrationTarget, rawKey: Buffer, key: string, type: RedisType): Promise<string | undefined> {
  if (type === "string") {
    const [a, b] = [await source.readString(rawKey), await target.readString(key)];
    return a && b && a.equals(b) ? undefined : "string value differs";
  }
  if (type === "hash") {
    const a = await source.readHash(rawKey);
    const b = await target.readHash(key);
    if (a.length !== b.size) return `hash has ${b.size} fields in the target, ${a.length} in the source`;
    for (const [field, value] of a) {
      const other = b.get(field.toString("utf8"));
      if (!other || !other.equals(value)) return `field ${field.toString("utf8")} differs`;
    }
    return undefined;
  }
  if (type === "list") {
    return sameBytes(await source.readList(rawKey), await target.readList(key)) ? undefined : "list items or order differ";
  }
  if (type === "set") {
    return sameBytes(sortedBytes(await source.readSet(rawKey)), sortedBytes(await target.readSet(key))) ? undefined : "set members differ";
  }
  const a = await source.readZset(rawKey);
  const b = await target.readZset(key);
  if (a.length !== b.size) return `sorted set has ${b.size} members in the target, ${a.length} in the source`;
  for (const [member, value] of a) {
    if (b.get(member.toString("utf8")) !== value) return `member ${member.toString("utf8")} score differs`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Command analysis
// ---------------------------------------------------------------------------

export interface CommandUsage {
  command: string;
  calls: number;
  supported: boolean;
}

export interface CommandReport {
  source: string;
  commands: CommandUsage[];
  unsupported: CommandUsage[];
  note: string;
}

/**
 * Reads the source's INFO commandstats (commands and call counts since its
 * last restart or CONFIG RESETSTAT) and marks which SSDiskDB implements.
 * Commands that only administer Redis itself (CONFIG, SLOWLOG, ...) also
 * show as unsupported; they matter only if the application sends them.
 */
export async function analyzeRedisCommands(source: RedisSource): Promise<CommandReport> {
  const info = asString(await source.client.call("INFO", "commandstats"));
  const usage = new Map<string, number>();
  for (const line of info.split(/\r?\n/)) {
    const match = /^cmdstat_([^:]+):calls=(\d+)/.exec(line);
    if (!match) continue;
    const command = match[1].split("|")[0].toUpperCase();
    usage.set(command, (usage.get(command) ?? 0) + Number(match[2]));
  }
  if (usage.size === 0) {
    throw new Error("The source returned no INFO commandstats: it may not be Redis, or its statistics were just reset (run your workload first)");
  }
  const commands = [...usage].map(([command, calls]) => ({ command, calls, supported: isSupportedCommand(command) }))
    .sort((a, b) => b.calls - a.calls || a.command.localeCompare(b.command));
  return {
    source: source.description,
    commands,
    unsupported: commands.filter((usage) => !usage.supported),
    note: "Counts come from the source's INFO commandstats since its last restart. Run your application's normal workload first."
  };
}

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

const CHUNK = 500;

/** A Redis-protocol target, normally an SSDiskDB RESP listener. */
export class RespMigrationTarget implements MigrationTarget {
  constructor(private readonly client: RespClient) {}

  get description(): string {
    return redactUrl(this.client.url);
  }

  async exists(key: string): Promise<boolean> { return Number(await this.client.call("EXISTS", key)) > 0; }
  async delete(key: string): Promise<void> { await this.client.call("DEL", key); }
  private async expire(key: string, ttl?: number): Promise<void> {
    if (ttl !== undefined) await this.client.call("PEXPIRE", key, Math.max(1, Math.round(ttl)));
  }
  async writeString(key: string, value: Buffer, ttl?: number): Promise<void> {
    if (ttl === undefined) await this.client.call("SET", key, value);
    else await this.client.call("SET", key, value, "PX", Math.max(1, Math.round(ttl)));
  }
  async writeHash(key: string, entries: Array<[string, Buffer]>, ttl?: number): Promise<void> {
    for (let i = 0; i < entries.length; i += CHUNK) await this.client.call("HSET", key, ...entries.slice(i, i + CHUNK).flat());
    await this.expire(key, ttl);
  }
  async writeList(key: string, items: Buffer[], ttl?: number): Promise<void> {
    for (let i = 0; i < items.length; i += CHUNK) await this.client.call("RPUSH", key, ...items.slice(i, i + CHUNK));
    await this.expire(key, ttl);
  }
  async writeSet(key: string, members: Buffer[], ttl?: number): Promise<void> {
    for (let i = 0; i < members.length; i += CHUNK) await this.client.call("SADD", key, ...members.slice(i, i + CHUNK));
    await this.expire(key, ttl);
  }
  async writeZset(key: string, entries: Array<[string, number]>, ttl?: number): Promise<void> {
    for (let i = 0; i < entries.length; i += CHUNK) {
      await this.client.call("ZADD", key, ...entries.slice(i, i + CHUNK).flatMap(([member, value]) => [String(value), member]));
    }
    await this.expire(key, ttl);
  }
  async type(key: string): Promise<string> { return asString(await this.client.call("TYPE", key)); }
  async pttl(key: string): Promise<number> { return Number(await this.client.call("PTTL", key)); }
  async readString(key: string): Promise<Buffer | undefined> {
    const reply = await this.client.call("GET", key);
    return reply === null ? undefined : bytes(reply);
  }
  async readHash(key: string): Promise<Map<string, Buffer>> {
    const flat = await this.client.call("HGETALL", key) as RespReply[];
    const map = new Map<string, Buffer>();
    for (let i = 0; i < flat.length; i += 2) map.set(asString(flat[i]), bytes(flat[i + 1]));
    return map;
  }
  async readList(key: string): Promise<Buffer[]> { return (await this.client.call("LRANGE", key, 0, -1) as RespReply[]).map(bytes); }
  async readSet(key: string): Promise<Buffer[]> { return (await this.client.call("SMEMBERS", key) as RespReply[]).map(bytes); }
  async readZset(key: string): Promise<Map<string, number>> {
    const flat = await this.client.call("ZRANGE", key, 0, -1, "WITHSCORES") as RespReply[];
    const map = new Map<string, number>();
    for (let i = 0; i < flat.length; i += 2) map.set(asString(flat[i]), score(flat[i + 1]));
    return map;
  }
  async count(): Promise<number> { return Number(await this.client.call("DBSIZE")); }
  async close(): Promise<void> { await this.client.close(); }
}

/** Calls a native operation (directly, or through a running server's control channel). */
export type NativeCall = (method: string, args: unknown[]) => Promise<any>;

/** Value as SSDiskDB stores it: a string when the bytes are UTF-8, else a Buffer. */
function nativeValue(value: Buffer): string | Buffer {
  return decodeArg(value);
}

function nativeBytes(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string") return Buffer.from(value, "utf8");
  return Buffer.from(JSON.stringify(value), "utf8");
}

/** A local SSDiskDB database, written through the native API (exact TTLs, binary values as Buffers). */
export class NativeMigrationTarget implements MigrationTarget {
  constructor(private readonly call: NativeCall, readonly description: string, private readonly onClose: () => Promise<void> = async () => {}) {}

  async exists(key: string): Promise<boolean> { return Boolean(await this.call("exists", [key])); }
  async delete(key: string): Promise<void> { await this.call("del", [key]); }
  private async expire(key: string, ttl?: number): Promise<void> {
    if (ttl !== undefined) await this.call("pexpire", [key, Math.max(1, Math.round(ttl))]);
  }
  async writeString(key: string, value: Buffer, ttl?: number): Promise<void> {
    await this.call("set", [key, nativeValue(value), ttl === undefined ? {} : { ttl: Math.max(1, Math.round(ttl)) }]);
  }
  async writeHash(key: string, entries: Array<[string, Buffer]>, ttl?: number): Promise<void> {
    for (let i = 0; i < entries.length; i += CHUNK) {
      const values = Object.fromEntries(entries.slice(i, i + CHUNK).map(([field, value]) => [field, nativeValue(value)]));
      await this.call("hmset", [key, values, ttl === undefined ? {} : { ttl: Math.max(1, Math.round(ttl)) }]);
    }
  }
  async writeList(key: string, items: Buffer[], ttl?: number): Promise<void> {
    for (let i = 0; i < items.length; i += CHUNK) await this.call("rpush", [key, items.slice(i, i + CHUNK).map(nativeValue)]);
    await this.expire(key, ttl);
  }
  async writeSet(key: string, members: Buffer[], ttl?: number): Promise<void> {
    for (let i = 0; i < members.length; i += CHUNK) await this.call("sadd", [key, members.slice(i, i + CHUNK).map(nativeValue)]);
    await this.expire(key, ttl);
  }
  async writeZset(key: string, entries: Array<[string, number]>, ttl?: number): Promise<void> {
    const options = ttl === undefined ? {} : { ttl: Math.max(1, Math.round(ttl)) };
    for (let i = 0; i < entries.length; i += 100) {
      await Promise.all(entries.slice(i, i + 100).map(([member, value]) => this.call("zset", [key, member, value, options])));
    }
  }
  async type(key: string): Promise<string> { return String(await this.call("type", [key])); }
  async pttl(key: string): Promise<number> { return Number(await this.call("pttl", [key])); }
  async readString(key: string): Promise<Buffer | undefined> {
    const value = await this.call("get", [key]);
    return value === undefined ? undefined : nativeBytes(value);
  }
  async readHash(key: string): Promise<Map<string, Buffer>> {
    return new Map(Object.entries(await this.call("hgetall", [key]) as Record<string, unknown>).map(([field, value]) => [field, nativeBytes(value)]));
  }
  async readList(key: string): Promise<Buffer[]> { return (await this.call("lrange", [key, 0, -1]) as unknown[]).map(nativeBytes); }
  async readSet(key: string): Promise<Buffer[]> { return (await this.call("smembers", [key]) as unknown[]).map(nativeBytes); }
  async readZset(key: string): Promise<Map<string, number>> {
    const entries = await this.call("zrange", [key, 0, -1, { withScores: true }]) as Array<{ member: string; score: number }>;
    return new Map(entries.map((entry) => [entry.member, entry.score]));
  }
  async count(): Promise<number> { return Number(await this.call("dbsize", [])); }
  async close(): Promise<void> { await this.onClose(); }
}
