import crypto from "node:crypto";
import type { Level } from "level";
import { startDashboardServer, DashboardServer, DashboardTlsOptions } from "../dashboard/server.ts";
import { encodeRecord, decodeRecord } from "./codec.ts";
import { jsonPathDelete, jsonPathGet, jsonPathSet, parseJsonPath } from "./json-path.ts";
import { DATA_OPERATIONS } from "./operation-catalog.ts";
import {
  DATA_PREFIXES,
  KIND_TYPE_NAMES,
  escapeKeyName,
  parseStorageKey,
  readableStorageKey,
  serverNamespacePrefix,
  splitNamespace,
  storageKey,
  storagePrefix,
  ttlIndexKey
} from "./keys.ts";
import { Metrics } from "./metrics.ts";
import { TTLEngine, TTLOptions } from "./ttl.ts";
import { LRUCache, CacheOptions } from "./cache.ts";
import { StatsSnapshot } from "./metrics.ts";
import { ConfigStore } from "./config-store.ts";
import { startControlServer, ControlServerHandle } from "./control.ts";
import { GrpcSSDiskDBClient, GrpcClientOptions, GrpcTlsClientOptions } from "./grpc/client.ts";
import { startGrpcServer as createGrpcServer, GrpcServerHandle, GrpcServerOptions } from "./grpc/server.ts";
import { PubSubBroker, PubSubSubscription } from "./pubsub.ts";
import { startRespServer as createRespServer, RespServerHandle, RespServerOptions } from "./resp/server.ts";

export interface TransactionResult {
  queued: boolean;
  results?: any[];
  aborted?: boolean;
}

/** Options for del() and unlink(). */
export interface DelOptions {
  /** Delete only this type of the key: string, hash, zset, list, set, pf, geo, stream or json. */
  type?: string;
}

export interface SetOptions {
  /** Expire after this many milliseconds. */
  ttl?: number;
  /** set() only: write only if the key does not exist (Redis NX). */
  nx?: boolean;
  /** set() only: write only if the key exists (Redis XX). */
  xx?: boolean;
  /** set() only: keep the key's current expiry (Redis KEEPTTL). */
  keepTtl?: boolean;
  /** set() only: resolve to the previous value instead of 1/0 (Redis GET). */
  get?: boolean;
}

export type MSetEntry = [string, any] | { key: string; value: any; ttl?: number };
export type BatchOperation =
  | { type: "set"; key: string; value: any; ttl?: number }
  | { type: "delete"; key: string };
export interface ScanOptions {
  prefix?: string;
  limit?: number;
  cursor?: string | null;
}
export interface ScanResult {
  cursor: string | null;
  entries: Array<{ key: string; value: any }>;
}
export interface KeyPageOptions {
  cursor?: string | null;
  limit?: number;
  search?: string;
  type?: string;
  namespace?: string;
}
export interface KeyPageResult {
  cursor: string | null;
  entries: Array<{ key: string; value: any }>;
}

export interface SSDiskDBClient {
  startRespServer(options?: RespServerOptions): Promise<string>;
  multi(): Promise<true>;
  exec(): Promise<any[]>;
  discard(): Promise<true>;
  watch(keys: string[]): Promise<true>;
  unwatch(): Promise<true>;
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string, listener: (message: string) => void): Promise<PubSubSubscription>;
  unsubscribe(channel?: string): Promise<number>;
  psubscribe(pattern: string, listener: (channel: string, message: string) => void): Promise<PubSubSubscription>;
  punsubscribe(pattern?: string): Promise<number>;
  pubsubChannels(pattern?: string): Promise<string[]>;
  pubsubNumsub(channel: string): Promise<number>;
  set(key: string, value: any, options?: SetOptions): Promise<any>;
  get(key: string): Promise<any>;
  setnx(key: string, value: any, options?: SetOptions): Promise<number>;
  getset(key: string, value: any, options?: SetOptions): Promise<any>;
  append(key: string, value: string): Promise<number>;
  strlen(key: string): Promise<number>;
  del(key: string, options?: DelOptions): Promise<any>;
  unlink(key: string, options?: DelOptions): Promise<any>;
  exists(key: string): Promise<boolean>;
  expire(key: string, ttl: number): Promise<boolean>;
  expireat(key: string, timestampMs: number): Promise<boolean>;
  pexpire(key: string, ttl: number): Promise<boolean>;
  ttl(key: string): Promise<number>;
  pttl(key: string): Promise<number>;
  persist(key: string): Promise<boolean>;
  type(key: string): Promise<string>;
  rename(key: string, newKey: string): Promise<void>;
  renamenx(key: string, newKey: string): Promise<boolean>;
  keys(pattern?: string): Promise<string[]>;
  randomkey(): Promise<string | undefined>;
  dbsize(): Promise<number>;
  flushall(): Promise<void>;
  mget(keys: string[]): Promise<any[]>;
  mset(entries: MSetEntry[]): Promise<number>;
  msetnx(entries: MSetEntry[]): Promise<number>;
  mdelete(keys: string[]): Promise<number>;
  batch(operations: BatchOperation[]): Promise<number>;
  scan(options?: ScanOptions): Promise<ScanResult>;
  streamScan(options?: ScanOptions): AsyncIterable<{ key: string; value: any }>;
  stats(): Promise<StatsSnapshot>;
  startGrpcServer(options?: GrpcServerOptions): Promise<string>;
  incr(key: string, num?: number): Promise<number>;
  decr(key: string, num?: number): Promise<number>;
  incrby(key: string, num: number): Promise<number>;
  decrby(key: string, num: number): Promise<number>;

  hset(name: string, key: string, value: any, options?: SetOptions): Promise<any>;
  hget(name: string, key: string): Promise<any>;
  hdel(name: string, key: string): Promise<any>;
  hgetall(name: string): Promise<Record<string, any>>;
  hmget(name: string, fields: string[]): Promise<any[]>;
  hmset(name: string, values: Record<string, any>, options?: SetOptions): Promise<number>;
  hexists(name: string, key: string): Promise<boolean>;
  hlen(name: string): Promise<number>;
  hkeys(name: string): Promise<string[]>;
  hvals(name: string): Promise<any[]>;
  hincrby(name: string, key: string, amount: number): Promise<number>;

  zset(name: string, key: string, score: number, options?: SetOptions): Promise<any>;
  zget(name: string, key: string): Promise<any>;
  zdel(name: string, key: string): Promise<any>;
  zrem(name: string, key: string): Promise<number>;
  zrange(name: string, start: number, stop: number): Promise<string[]>;
  zrank(name: string, key: string): Promise<number | undefined>;
  zscore(name: string, key: string): Promise<number | undefined>;
  zcard(name: string): Promise<number>;

  lpush(name: string, values: any[]): Promise<number>;
  rpush(name: string, values: any[]): Promise<number>;
  lpop(name: string): Promise<any>;
  rpop(name: string): Promise<any>;
  lrange(name: string, start: number, stop: number): Promise<any[]>;
  llen(name: string): Promise<number>;
  lindex(name: string, index: number): Promise<any>;

  sadd(name: string, values: any[]): Promise<number>;
  srem(name: string, values: any[]): Promise<number>;
  smembers(name: string): Promise<any[]>;
  sismember(name: string, value: any): Promise<boolean>;
  scard(name: string): Promise<number>;
  setbit(key: string, offset: number, value: 0 | 1): Promise<number>;
  getbit(key: string, offset: number): Promise<number>;
  bitcount(key: string): Promise<number>;
  bitop(operation: "AND" | "OR" | "XOR", destination: string, keys: string[]): Promise<number>;
  bitfield(key: string, operations: Array<{ operation: "GET" | "SET" | "INCRBY"; offset: number; value?: number }>): Promise<Array<number | null>>;
  pfadd(key: string, values: any[]): Promise<number>;
  pfcount(keys: string[]): Promise<number>;
  pfmerge(destination: string, sources: string[]): Promise<number>;
  geoadd(key: string, entries: Array<{ longitude: number; latitude: number; member: string }>): Promise<number>;
  geodist(key: string, first: string, second: string, unit?: "m" | "km" | "mi"): Promise<number | undefined>;
  geosearch(key: string, longitude: number, latitude: number, radius: number, unit?: "m" | "km" | "mi"): Promise<string[]>;
  xadd(key: string, fields: Record<string, any>, id?: string): Promise<string>;
  xrange(key: string, start?: string, end?: string, count?: number): Promise<Array<{ id: string; fields: Record<string, any> }>>;
  xread(streams: Record<string, string>, count?: number): Promise<Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }>>;
  jsonset(key: string, value: any, path?: string): Promise<true>;
  jsonget(key: string, path?: string): Promise<any>;
  jsondel(key: string, path?: string): Promise<number>;

  close(): Promise<void>;

  // Dashboard & CLI configurations
  startDashboard(port?: number, tls?: DashboardTlsOptions): Promise<void>;
  getAllKeys(): Promise<{ key: string; value: any }[]>;
  getAllKeysPage(options?: KeyPageOptions): Promise<KeyPageResult>;
  flush(): Promise<void>;
  setCredentials(username: string, passwordHash: string): Promise<void>;
  getCredentials(): Promise<{ username: string; passwordHash: string }>;
}

/** Upper bounds that protect a database from oversized single requests. */
export interface DatabaseLimits {
  /** Highest bit offset (exclusive) for setbit/getbit/bitfield. Default 2^26: 8 MB of bits. */
  maxBitOffset?: number;
}

const DEFAULT_MAX_BIT_OFFSET = 8 * 1024 * 1024 * 8;
const NOT_AN_INTEGER = "ERR value is not an integer or out of range";

/** `value` as a safe integer, or a TypeError with Redis's message. */
function assertSafeInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new TypeError(NOT_AN_INTEGER);
  return value;
}

/** A stored counter: an integer number or a string of digits. Anything else is an error. */
function storedInteger(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^[-+]?\d+$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
  throw new TypeError(NOT_AN_INTEGER);
}

/** A stream entry ID: milliseconds and a sequence number within them. */
export interface StreamId {
  ms: number;
  seq: number;
}

const INVALID_STREAM_ID = "ERR Invalid stream ID specified as stream command argument";

/** Parses `<ms>-<seq>` or `<ms>` (sequence 0). Anything else is a TypeError. */
export function parseStreamId(id: unknown): StreamId {
  const match = typeof id === "string" ? /^(\d+)(?:-(\d+))?$/.exec(id) : null;
  if (!match) throw new TypeError(INVALID_STREAM_ID);
  const ms = Number(match[1]);
  const seq = match[2] === undefined ? 0 : Number(match[2]);
  if (!Number.isSafeInteger(ms) || !Number.isSafeInteger(seq)) throw new TypeError(INVALID_STREAM_ID);
  return { ms, seq };
}

function compareStreamIds(left: StreamId, right: StreamId): number {
  return left.ms - right.ms || left.seq - right.seq;
}

/** A stored entry's ID. Lenient, because 0.3 accepted any string as an explicit ID. */
function storedStreamId(id: string): StreamId {
  const parts = String(id).split("-").map((part) => Number(part));
  return { ms: parts[0] || 0, seq: parts[1] || 0 };
}

/** An XRANGE bound: `-`/`+`, an ID, a bare ms (all of its sequences), or `(` for exclusive. */
function streamBound(value: string, side: "start" | "end"): { id: StreamId; exclusive: boolean } {
  if (value === (side === "start" ? "-" : "+")) {
    return { id: side === "start" ? { ms: 0, seq: 0 } : { ms: Number.MAX_SAFE_INTEGER, seq: Number.MAX_SAFE_INTEGER }, exclusive: false };
  }
  const exclusive = typeof value === "string" && value.startsWith("(");
  const text = exclusive ? value.slice(1) : value;
  const id = parseStreamId(text);
  if (side === "end" && !text.includes("-")) id.seq = Number.MAX_SAFE_INTEGER;
  return { id, exclusive };
}

export interface ConnectOptions {
  /** Request limits for a local database. */
  limits?: DatabaseLimits;
  storagePath?: string;
  /** @deprecated Client-side encryption was removed. Passing any value throws. */
  encryptionKey?: never;
  startDashboard?: boolean;
  dashboardPort?: number;
  dashboardTls?: DashboardTlsOptions;
  remoteUrl?: string;
  username?: string;
  password?: string;
  serverId?: string;
  apiKey?: string;
  ttl?: TTLOptions;
  cache?: CacheOptions;
  startGrpcServer?: boolean;
  grpc?: GrpcServerOptions;
  grpcTarget?: string;
  grpcTls?: GrpcTlsClientOptions;
  requestTimeoutMs?: number;
  startRespServer?: boolean;
  resp?: RespServerOptions;
}

function serialize(value: any): string {
  if (value === undefined) {
    return "null";
  }
  return JSON.stringify(value);
}

function deserialize(value: any): any {
  if (value === undefined || value === null) {
    return undefined;
  }
  const strValue = typeof value === "string" ? value : value.toString();
  try {
    return JSON.parse(strValue);
  } catch (e) {
    return strValue;
  }
}

export class DatabaseCore implements SSDiskDBClient {
  private db: Level<string, string>;
  private configStore?: ConfigStore;
  private controlServer?: ControlServerHandle;
  private dashboardServer?: DashboardServer;
  private grpcServer?: GrpcServerHandle;
  private respServer?: RespServerHandle;
  private ttlEngine: TTLEngine;
  private metrics = new Metrics();
  private cache: LRUCache;
  private keyTails = new Map<string, Promise<void>>();
  private pubsub = new PubSubBroker();
  private transactionQueue: Array<() => Promise<any>> = [];
  private transactionWatching = new Map<string, string>();
  private transactionActive = false;
  private directView?: DatabaseCore;
  private readonly maxBitOffset: number;

  /**
   * A view of this database that never joins a local MULTI transaction. The
   * transports and the CLI control channel call through it, so a transaction
   * opened in this process cannot capture or discard remote callers' writes.
   */
  direct(): DatabaseCore {
    if (!this.directView) {
      this.directView = new Proxy(this, {
        get(target, property, receiver) {
          if (property === "transactionActive") return false;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(receiver) : value;
        }
      });
    }
    return this.directView;
  }
  private subscriptions = new Map<string, Set<PubSubSubscription>>();
  private patternSubscriptions = new Map<string, Set<PubSubSubscription>>();

  constructor(
    db: Level<string, string>,
    ttlOptions: TTLOptions = {},
    cacheOptions: CacheOptions = {},
    config?: ConfigStore,
    limits: DatabaseLimits = {}
  ) {
    const maxBitOffset = limits.maxBitOffset ?? DEFAULT_MAX_BIT_OFFSET;
    if (!Number.isSafeInteger(maxBitOffset) || maxBitOffset < 1 || maxBitOffset > 2 ** 32) {
      throw new RangeError("limits.maxBitOffset must be an integer from 1 to 2^32");
    }
    this.maxBitOffset = maxBitOffset;
    this.db = db;
    this.configStore = config;
    this.cache = new LRUCache({ enabled: false, ...cacheOptions });
    this.ttlEngine = new TTLEngine(db, this.metrics, ttlOptions, (key, fn) => this.withKeyLock(key, fn));
    this.ttlEngine.start();
    this.queueWritesDuringMulti();
  }

  /**
   * Between multi() and exec()/discard(), every catalog operation that writes
   * (readOnly: false) is queued and answers "QUEUED"; reads run at once. One
   * wrapper per write method, so a new write operation cannot forget to queue.
   * Calls through direct() see transactionActive as false and run at once.
   */
  private queueWritesDuringMulti(): void {
    for (const operation of DATA_OPERATIONS) {
      if (operation.readOnly) continue;
      const method = (DatabaseCore.prototype as any)[operation.name] as ((...args: any[]) => Promise<any>) | undefined;
      if (typeof method !== "function") continue;
      Object.defineProperty(this, operation.name, {
        configurable: true,
        writable: true,
        value(this: DatabaseCore, ...args: any[]): Promise<any> {
          if (!this.transactionActive) return method.apply(this, args);
          this.transactionQueue.push(() => method.apply(this, args));
          return Promise.resolve("QUEUED");
        }
      });
    }
  }

  private getFullKey(prefix: string, name: string, key?: string): string {
    if (prefix === "h" || prefix === "z") return storageKey(prefix, name, key);
    if (key === undefined) {
      return `${prefix}:${name}`;
    }
    return `${prefix}:${name}:${key}`;
  }

  private async withKeyLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.keyTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.keyTails.set(key, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.keyTails.get(key) === tail) this.keyTails.delete(key);
    }
  }

  private async withKeyLocks<T>(keys: string[], operation: () => Promise<T>): Promise<T> {
    const orderedKeys = [...new Set(keys)].sort();
    const acquire = (index: number): Promise<T> => index === orderedKeys.length
      ? operation()
      : this.withKeyLock(orderedKeys[index], () => acquire(index + 1));
    return acquire(0);
  }

  private async readRecord(fullKey: string): Promise<{ payload: Buffer; expiresAt?: number } | undefined> {
    const raw = await this.db.get(fullKey, { valueEncoding: "buffer" } as any) as unknown as Buffer | undefined;
    if (raw === undefined) return undefined;
    const decoded = decodeRecord(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw)));
    return { payload: decoded.payload, expiresAt: decoded.expiresAt };
  }

  private async readRecords(fullKeys: string[]): Promise<Array<{ payload: Buffer; expiresAt?: number } | undefined>> {
    if (fullKeys.length === 0) return [];
    const values = await this.db.getMany(fullKeys, { valueEncoding: "buffer" } as any) as Array<Buffer | string | undefined>;
    return values.map((raw) => {
      if (raw === undefined) return undefined;
      const decoded = decodeRecord(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw)));
      return { payload: decoded.payload, expiresAt: decoded.expiresAt };
    });
  }

  private async readLiveRecord(fullKey: string): Promise<{ payload: Buffer; expiresAt?: number } | undefined> {
    const record = await this.readRecord(fullKey);
    if (!record) return undefined;
    if (record.expiresAt !== undefined && record.expiresAt <= Date.now()) {
      const batch = this.db.batch();
      batch.del(fullKey);
      batch.del(ttlIndexKey(record.expiresAt, fullKey));
      await batch.write();
      this.cache.invalidate(fullKey);
      this.metrics.recordExpired();
      return undefined;
    }
    return record;
  }

  private async writeRecord(fullKey: string, payload: Buffer, expiresAt?: number, previousExpiresAt?: number): Promise<void> {
    const encoded = encodeRecord(payload, expiresAt);
    if (expiresAt === undefined && previousExpiresAt === undefined) {
      await this.db.put(fullKey, encoded, { valueEncoding: "buffer" } as any);
    } else {
      const batch = this.db.batch();
      if (previousExpiresAt !== undefined) batch.del(ttlIndexKey(previousExpiresAt, fullKey));
      batch.put(fullKey, encoded, { valueEncoding: "buffer" } as any);
      if (expiresAt !== undefined) batch.put(ttlIndexKey(expiresAt, fullKey), "", { valueEncoding: "utf8" } as any);
      await batch.write();
    }
    this.cache.invalidate(fullKey);
    this.metrics.recordWrite(encoded.length);
  }

  /** Deletes a record and its TTL index entry; call inside the key's lock. 1 if a live record was removed. */
  private async removeLiveRecord(fullKey: string): Promise<number> {
    const record = await this.readLiveRecord(fullKey);
    if (!record) return 0;
    const batch = this.db.batch();
    batch.del(fullKey);
    if (record.expiresAt !== undefined) batch.del(ttlIndexKey(record.expiresAt, fullKey));
    await batch.write();
    this.cache.invalidate(fullKey);
    this.metrics.recordDelete();
    return 1;
  }

  private async commitRecords(
    records: Array<{ key: string; payload: Buffer; expiresAt?: number }>,
    deleteKeys: string[]
  ): Promise<number> {
    const keys = [...new Set([...records.map((record) => record.key), ...deleteKeys])];
    if (keys.length === 0) return 0;
    const batch = this.db.batch();
    // Old expiration rows are harmless: cleanup validates the current primary
    // record before deleting it, then removes stale rows. This keeps bulk writes
    // to one LevelDB batch without a separate metadata read per key.
    for (const key of deleteKeys) batch.del(key);
    for (const record of records) {
      const encoded = encodeRecord(record.payload, record.expiresAt);
      batch.put(record.key, encoded, { valueEncoding: "buffer" } as any);
      if (record.expiresAt !== undefined) {
        batch.put(ttlIndexKey(record.expiresAt, record.key), "", { valueEncoding: "utf8" } as any);
      }
      this.metrics.bytesWritten += encoded.length;
    }
    await batch.write();
    for (const key of keys) this.cache.invalidate(key);
    this.metrics.writes += records.length;
    this.metrics.deletes += deleteKeys.length;
    return records.length + deleteKeys.length;
  }

  async mget(keys: string[]): Promise<any[]> {
    const fullKeys = keys.map((key) => this.getFullKey("s", key));
    return this.withKeyLocks(fullKeys, async () => {
      const records = await this.readRecords(fullKeys);
      const now = Date.now();
      const expired: Array<{ key: string; expiresAt: number }> = [];
      const values = records.map((record, index) => {
        if (!record) return undefined;
        if (record.expiresAt !== undefined && record.expiresAt <= now) {
          expired.push({ key: fullKeys[index], expiresAt: record.expiresAt });
          return undefined;
        }
        this.metrics.recordRead(record.payload.length);
        return this.decodePayload(record.payload);
      });
      if (expired.length > 0) {
        const cleanup = this.db.batch();
        for (const record of expired) {
          cleanup.del(record.key);
          cleanup.del(ttlIndexKey(record.expiresAt, record.key));
        }
        await cleanup.write();
        expired.forEach(() => this.metrics.recordExpired());
      }
      return values;
    });
  }

  async mset(entries: MSetEntry[]): Promise<number> {
    const records = new Map<string, { key: string; payload: Buffer; expiresAt?: number }>();
    for (const entry of entries) {
      const [key, value, ttl] = Array.isArray(entry)
        ? [entry[0], entry[1], undefined]
        : [entry.key, entry.value, entry.ttl];
      records.set(this.getFullKey("s", key), {
        key: this.getFullKey("s", key),
        payload: this.encodePayload(value),
        expiresAt: ttl === undefined ? undefined : this.validateTtl(ttl)
      });
    }
    const list = [...records.values()];
    return this.withKeyLocks(list.map((record) => record.key), () => this.commitRecords(list, []));
  }

  async msetnx(entries: MSetEntry[]): Promise<number> {
    const records = new Map<string, { key: string; payload: Buffer; expiresAt?: number }>();
    for (const entry of entries) {
      const [key, value, ttl] = Array.isArray(entry)
        ? [entry[0], entry[1], undefined]
        : [entry.key, entry.value, entry.ttl];
      if (typeof key !== "string") throw new TypeError("MSET key must be a string");
      records.set(this.getFullKey("s", key), {
        key: this.getFullKey("s", key),
        payload: this.encodePayload(value),
        expiresAt: ttl === undefined ? undefined : this.validateTtl(ttl)
      });
    }
    const fullKeys = [...records.keys()];
    return this.withKeyLocks(fullKeys, async () => {
      const existing = await this.readRecords(fullKeys);
      const now = Date.now();
      if (existing.some((record, index) => record && (record.expiresAt === undefined || record.expiresAt > now))) return 0;
      return this.commitRecords([...records.values()], []);
    });
  }

  async mdelete(keys: string[]): Promise<number> {
    const fullKeys = [...new Set(keys.map((key) => this.getFullKey("s", key)))];
    return this.withKeyLocks(fullKeys, () => this.commitRecords([], fullKeys));
  }

  async batch(operations: BatchOperation[]): Promise<number> {
    const finalOperations = new Map<string, BatchOperation>();
    for (const operation of operations) {
      if (operation.type !== "set" && operation.type !== "delete") {
        throw new TypeError("Batch operation type must be 'set' or 'delete'");
      }
      if (typeof operation.key !== "string") throw new TypeError("Batch operation key must be a string");
      finalOperations.set(this.getFullKey("s", operation.key), operation);
    }
    const records: Array<{ key: string; payload: Buffer; expiresAt?: number }> = [];
    const deleteKeys: string[] = [];
    for (const [key, operation] of finalOperations) {
      if (operation.type === "delete") deleteKeys.push(key);
      else records.push({
        key,
        payload: this.encodePayload(operation.value),
        expiresAt: operation.ttl === undefined ? undefined : this.validateTtl(operation.ttl)
      });
    }
    return this.withKeyLocks([...records.map((record) => record.key), ...deleteKeys], () => this.commitRecords(records, deleteKeys));
  }

  async scan(options: ScanOptions = {}): Promise<ScanResult> {
    const prefix = options.prefix ?? "";
    const limit = options.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
      throw new RangeError("Scan limit must be an integer from 1 to 5000");
    }
    const keyPrefix = this.getFullKey("s", prefix);
    const start = options.cursor ? undefined : keyPrefix;
    const end = `${keyPrefix}\uffff`;
    const iter = this.db.iterator({
      ...(start === undefined ? { gt: options.cursor! } : { gte: start }),
      lte: end,
      keys: true,
      values: true,
      valueEncoding: "buffer"
    } as any);
    const entries: Array<{ key: string; value: any }> = [];
    let lastKey: string | null = null;
    let hasMore = false;
    const now = Date.now();
    for await (const [rawKey, rawValue] of iter) {
      const key = String(rawKey);
      if (!key.startsWith(keyPrefix)) break;
      const record = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (record.expiresAt !== undefined && record.expiresAt <= now) continue;
      if (entries.length === limit) {
        hasMore = true;
        break;
      }
      entries.push({ key: key.substring(2), value: this.decodePayload(record.payload) });
      lastKey = key;
      this.metrics.recordRead(record.payload.length);
    }
    return { cursor: hasMore ? lastKey : null, entries };
  }

  async *streamScan(options: ScanOptions = {}): AsyncIterable<{ key: string; value: any }> {
    let cursor = options.cursor ?? undefined;
    const pageSize = Math.min(options.limit ?? 500, 5000);
    while (true) {
      const page = await this.scan({ ...options, limit: pageSize, cursor });
      for (const entry of page.entries) yield entry;
      if (!page.cursor) return;
      cursor = page.cursor;
    }
  }

  async stats(): Promise<StatsSnapshot> {
    return this.metrics.snapshot();
  }

  /** Bit offsets are integers in [0, limits.maxBitOffset) and below 2^32. */
  private assertBitOffset(offset: unknown): number {
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset >= 2 ** 32 || offset >= this.maxBitOffset) {
      throw new RangeError("ERR bit offset is not an integer or out of range");
    }
    return offset;
  }

  async setbit(key: string, offset: number, value: 0 | 1): Promise<number> {
    this.assertBitOffset(offset);
    if (value !== 0 && value !== 1) throw new RangeError("BIT value must be 0 or 1");
    const fullKey = this.getFullKey("s", key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      let bytes = record ? (this.decodePayload(record.payload) as Buffer) : Buffer.alloc(0);
      if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(typeof bytes === "string" ? bytes : "");
      const byteIndex = Math.floor(offset / 8);
      const bitIndex = 7 - (offset % 8);
      if (bytes.length <= byteIndex) bytes = Buffer.concat([bytes, Buffer.alloc(byteIndex + 1 - bytes.length)]);
      const previous = (bytes[byteIndex] >> bitIndex) & 1;
      if (value === 1) bytes[byteIndex] |= 1 << bitIndex;
      else bytes[byteIndex] &= ~(1 << bitIndex);
      await this.writeRecord(fullKey, this.encodePayload(bytes), record?.expiresAt);
      return previous;
    });
  }

  async getbit(key: string, offset: number): Promise<number> {
    this.assertBitOffset(offset);
    const value = await this.get(key);
    if (!Buffer.isBuffer(value) && typeof value !== "string") return 0;
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const byteIndex = Math.floor(offset / 8);
    if (byteIndex >= bytes.length) return 0;
    return (bytes[byteIndex] >> (7 - (offset % 8))) & 1;
  }

  async bitcount(key: string): Promise<number> {
    const value = await this.get(key);
    if (!Buffer.isBuffer(value) && typeof value !== "string") return 0;
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let count = 0;
    for (const byte of bytes) {
      count += byte.toString(2).split("1").length - 1;
    }
    return count;
  }

  async bitop(operation: "AND" | "OR" | "XOR", destination: string, keys: string[]): Promise<number> {
    if (!["AND", "OR", "XOR"].includes(operation)) throw new RangeError("Unsupported BITOP operation");
    if (keys.length === 0) throw new RangeError("BITOP requires at least one source key");
    const buffers = await Promise.all(keys.map(async (key) => {
      const value = await this.get(key);
      if (!Buffer.isBuffer(value) && typeof value !== "string") return Buffer.alloc(0);
      return Buffer.isBuffer(value) ? value : Buffer.from(value);
    }));
    const length = operation === "AND" ? Math.min(...buffers.map((buffer) => buffer.length)) : Math.max(0, ...buffers.map((buffer) => buffer.length));
    const result = Buffer.alloc(length);
    for (let i = 0; i < length; i++) {
      let byte = operation === "AND" ? 255 : 0;
      for (let j = 0; j < buffers.length; j++) {
        const current = buffers[j][i] ?? 0;
        if (operation === "AND") byte &= j < buffers.length ? current : 0;
        if (operation === "OR") byte |= current;
        if (operation === "XOR") byte = j === 0 ? current : byte ^ current;
      }
      result[i] = byte;
    }
    await this.set(destination, result);
    return result.length;
  }

  async bitfield(key: string, operations: Array<{ operation: "GET" | "SET" | "INCRBY"; offset: number; value?: number }>): Promise<Array<number | null>> {
    for (const operation of operations) {
      if (!["GET", "SET", "INCRBY"].includes(operation.operation)) throw new RangeError("Unsupported BITFIELD operation");
      this.assertBitOffset(operation.offset);
    }
    const results: Array<number | null> = [];
    for (const operation of operations) {
      if (operation.operation === "GET") {
        results.push(await this.getbit(key, operation.offset));
      } else {
        const previous = await this.getbit(key, operation.offset);
        const value = operation.operation === "INCRBY" ? previous + (operation.value ?? 1) : (operation.value ?? 0);
        results.push(await this.setbit(key, operation.offset, value === 0 ? 0 : 1));
        if (operation.operation === "INCRBY") results[results.length - 1] = value;
      }
    }
    return results;
  }

  async pfadd(key: string, values: any[]): Promise<number> {
    const fullKey = `pf:${key}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : [];
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a HyperLogLog key");
      const set = new Set(current.map((value) => JSON.stringify(value)));
      let added = 0;
      for (const value of values) {
        const encoded = JSON.stringify(value);
        if (!set.has(encoded)) {
          set.add(encoded);
          added++;
        }
      }
      await this.writeRecord(fullKey, this.encodePayload([...set].map((value) => JSON.parse(value))), record?.expiresAt);
      return added > 0 ? 1 : 0;
    });
  }

  async pfcount(keys: string[]): Promise<number> {
    const members = new Set<string>();
    for (const key of keys) {
      const record = await this.readLiveRecord(`pf:${key}`);
      if (!record) continue;
      const values = this.decodePayload(record.payload);
      if (Array.isArray(values)) for (const value of values) members.add(JSON.stringify(value));
    }
    return members.size;
  }

  /** Writes the union of `destination` and every source to `destination`, keeping its TTL. */
  async pfmerge(destination: string, sources: string[]): Promise<number> {
    const fullKey = `pf:${destination}`;
    return this.withKeyLock(fullKey, async () => {
      const values = new Set<string>();
      const current = await this.readLiveRecord(fullKey);
      for (const record of [current, ...await Promise.all(sources.map((key) => this.readLiveRecord(`pf:${key}`)))]) {
        if (!record) continue;
        const members = this.decodePayload(record.payload);
        if (!Array.isArray(members)) throw new TypeError("WRONGTYPE Operation against a HyperLogLog key");
        for (const value of members) values.add(JSON.stringify(value));
      }
      const parsed = [...values].map((value) => JSON.parse(value));
      await this.writeRecord(fullKey, this.encodePayload(parsed), current?.expiresAt);
      return parsed.length;
    });
  }

  async geoadd(key: string, entries: Array<{ longitude: number; latitude: number; member: string }>): Promise<number> {
    if (!Array.isArray(entries)) throw new TypeError("GEOADD entries must be an array");
    for (const { longitude, latitude, member } of entries) {
      // The range Redis accepts: what Web Mercator (and so geohash-based search) can index.
      if (typeof longitude !== "number" || typeof latitude !== "number" || !(longitude >= -180 && longitude <= 180) ||
        !(latitude >= -85.05112878 && latitude <= 85.05112878)) {
        throw new RangeError(`ERR invalid longitude,latitude pair ${longitude},${latitude}`);
      }
      if (typeof member !== "string") throw new TypeError("GEOADD member must be a string");
    }
    const fullKey = `geo:${key}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : [];
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a geospatial key");
      const map = new Map<string, { longitude: number; latitude: number; member: string }>();
      for (const entry of current) map.set(entry.member, entry);
      let added = 0;
      for (const entry of entries) {
        if (!map.has(entry.member)) added++;
        map.set(entry.member, entry);
      }
      await this.writeRecord(fullKey, this.encodePayload([...map.values()]), record?.expiresAt);
      return added;
    });
  }

  private haversine(first: { longitude: number; latitude: number }, second: { longitude: number; latitude: number }): number {
    const radians = (value: number) => value * Math.PI / 180;
    const dLat = radians(second.latitude - first.latitude);
    const dLon = radians(second.longitude - first.longitude);
    const lat1 = radians(first.latitude);
    const lat2 = radians(second.latitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  async geodist(key: string, first: string, second: string, unit: "m" | "km" | "mi" = "m"): Promise<number | undefined> {
    const record = await this.readLiveRecord(`geo:${key}`);
    if (!record) return undefined;
    const entries = this.decodePayload(record.payload);
    if (!Array.isArray(entries)) return undefined;
    const left = entries.find((entry) => entry.member === first);
    const right = entries.find((entry) => entry.member === second);
    if (!left || !right) return undefined;
    const meters = this.haversine(left, right);
    if (unit === "km") return meters / 1000;
    if (unit === "mi") return meters / 1609.344;
    return meters;
  }

  async geosearch(key: string, longitude: number, latitude: number, radius: number, unit: "m" | "km" | "mi" = "m"): Promise<string[]> {
    const record = await this.readLiveRecord(`geo:${key}`);
    if (!record) return [];
    const entries = this.decodePayload(record.payload);
    if (!Array.isArray(entries)) return [];
    const radiusMeters = unit === "km" ? radius * 1000 : unit === "mi" ? radius * 1609.344 : radius;
    return entries.filter((entry) => this.haversine({ longitude, latitude }, entry) <= radiusMeters).map((entry) => entry.member);
  }

  /**
   * Appends an entry. With no ID (or `*`) the ID is `<now>-0`, or the last
   * entry's ms with the next sequence if the clock has not moved past it;
   * `<ms>-*` picks the sequence. Explicit IDs must be above the last one.
   */
  async xadd(key: string, fields: Record<string, any>, id?: string): Promise<string> {
    const fullKey = `x:${key}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const entries = record ? this.decodePayload(record.payload) : [];
      if (!Array.isArray(entries)) throw new TypeError("WRONGTYPE Operation against a stream key");
      const last = entries.length > 0 ? storedStreamId(entries[entries.length - 1].id) : undefined;
      let next: StreamId;
      if (id === undefined || id === "*") {
        const now = Date.now();
        next = last && now <= last.ms ? { ms: last.ms, seq: last.seq + 1 } : { ms: now, seq: 0 };
      } else if (typeof id === "string" && id.endsWith("-*")) {
        const { ms } = parseStreamId(id.slice(0, -2));
        next = last && ms === last.ms ? { ms, seq: last.seq + 1 } : { ms, seq: ms === 0 ? 1 : 0 };
      } else {
        next = parseStreamId(id);
        if (next.ms === 0 && next.seq === 0) throw new TypeError("ERR The ID specified in XADD must be greater than 0-0");
      }
      if (last && compareStreamIds(next, last) <= 0) {
        throw new TypeError("ERR The ID specified in XADD is equal or smaller than the target stream top item");
      }
      const entryId = `${next.ms}-${next.seq}`;
      entries.push({ id: entryId, fields });
      await this.writeRecord(fullKey, this.encodePayload(entries), record?.expiresAt);
      return entryId;
    });
  }

  private async streamEntries(key: string): Promise<Array<{ id: string; fields: Record<string, any> }>> {
    const record = await this.readLiveRecord(`x:${key}`);
    if (!record) return [];
    const entries = this.decodePayload(record.payload);
    if (!Array.isArray(entries)) throw new TypeError("WRONGTYPE Operation against a stream key");
    return entries;
  }

  /** Entries from `start` to `end`, both inclusive unless prefixed with `(`. */
  async xrange(key: string, start = "-", end = "+", count?: number): Promise<Array<{ id: string; fields: Record<string, any> }>> {
    const from = streamBound(start, "start");
    const to = streamBound(end, "end");
    const filtered = (await this.streamEntries(key)).filter((entry) => {
      const id = storedStreamId(entry.id);
      const afterStart = compareStreamIds(id, from.id);
      const beforeEnd = compareStreamIds(id, to.id);
      return (from.exclusive ? afterStart > 0 : afterStart >= 0) && (to.exclusive ? beforeEnd < 0 : beforeEnd <= 0);
    });
    return count && count > 0 ? filtered.slice(0, count) : filtered;
  }

  /** Entries after each stream's ID (exclusive, like Redis). `$` means none of those already there. */
  async xread(streams: Record<string, string>, count?: number): Promise<Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }>> {
    const result: Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }> = [];
    for (const [key, start] of Object.entries(streams)) {
      if (start === "$") continue;
      const after = parseStreamId(start);
      const entries = (await this.streamEntries(key)).filter((entry) => compareStreamIds(storedStreamId(entry.id), after) > 0);
      const limited = count && count > 0 ? entries.slice(0, count) : entries;
      if (limited.length > 0) result.push({ key, entries: limited });
    }
    return result;
  }

  async jsonset(key: string, value: any, path = "$"): Promise<true> {
    const segments = parseJsonPath(path);
    const fullKey = `json:${key}`;
    return this.withKeyLock(fullKey, async (): Promise<true> => {
      const record = await this.readLiveRecord(fullKey);
      if (segments.length === 0) {
        await this.writeRecord(fullKey, this.encodePayload(value), undefined, record?.expiresAt);
        return true;
      }
      const document = jsonPathSet(record ? this.decodePayload(record.payload) : {}, segments, value);
      await this.writeRecord(fullKey, this.encodePayload(document), record?.expiresAt);
      return true;
    });
  }

  async jsonget(key: string, path = "$"): Promise<any> {
    const segments = parseJsonPath(path);
    const record = await this.readLiveRecord(`json:${key}`);
    if (!record) return undefined;
    return jsonPathGet(this.decodePayload(record.payload), segments);
  }

  async jsondel(key: string, path = "$"): Promise<number> {
    const segments = parseJsonPath(path);
    const fullKey = `json:${key}`;
    return this.withKeyLock(fullKey, async () => {
      if (segments.length === 0) return this.removeLiveRecord(fullKey);
      const record = await this.readLiveRecord(fullKey);
      if (!record) return 0;
      const document = this.decodePayload(record.payload);
      if (!jsonPathDelete(document, segments)) return 0;
      await this.writeRecord(fullKey, this.encodePayload(document), record.expiresAt);
      return 1;
    });
  }

  async watch(keys: string[]): Promise<true> {
    for (const key of keys) {
      const fullKey = this.getFullKey("s", key);
      const record = await this.readRecord(fullKey);
      this.transactionWatching.set(fullKey, record ? `${record.expiresAt ?? ""}:${record.payload.toString("base64")}` : "none");
    }
    return true;
  }

  async unwatch(): Promise<true> {
    this.transactionWatching.clear();
    return true;
  }

  async multi(): Promise<true> {
    this.transactionActive = true;
    this.transactionQueue = [];
    return true;
  }

  async exec(): Promise<any[]> {
    if (!this.transactionActive) throw new Error("EXEC without MULTI");
    const queue = this.transactionQueue;
    const keys = [...this.transactionWatching.keys()];
    this.transactionActive = false;
    this.transactionQueue = [];
    if (keys.length > 0) {
      const unchanged = await Promise.all(keys.map(async (fullKey) => {
        const record = await this.readRecord(fullKey);
        const current = record ? `${record.expiresAt ?? ""}:${record.payload.toString("base64")}` : "none";
        return current === this.transactionWatching.get(fullKey);
      }));
      if (unchanged.some((value) => !value)) {
        this.transactionWatching.clear();
        throw new Error("Transaction aborted: watched key changed");
      }
    }
    const results: any[] = [];
    for (const operation of queue) results.push(await operation());
    this.transactionWatching.clear();
    return results;
  }

  async discard(): Promise<true> {
    this.transactionActive = false;
    this.transactionQueue = [];
    this.transactionWatching.clear();
    return true;
  }

  async publish(channel: string, message: string): Promise<number> {
    return this.pubsub.publish(channel, String(message));
  }

  /**
   * Adds a listener. The returned handle removes only that listener;
   * unsubscribe(channel) removes every listener this client added to it.
   */
  async subscribe(channel: string, listener: (message: string) => void): Promise<PubSubSubscription> {
    return this.track(this.subscriptions, channel, this.pubsub.subscribe(channel, listener));
  }

  async unsubscribe(channel?: string): Promise<number> {
    return this.untrack(this.subscriptions, channel);
  }

  async psubscribe(pattern: string, listener: (channel: string, message: string) => void): Promise<PubSubSubscription> {
    return this.track(this.patternSubscriptions, pattern, this.pubsub.psubscribe(pattern, listener));
  }

  async punsubscribe(pattern?: string): Promise<number> {
    return this.untrack(this.patternSubscriptions, pattern);
  }

  private track(registry: Map<string, Set<PubSubSubscription>>, name: string, inner: PubSubSubscription): PubSubSubscription {
    let handles = registry.get(name);
    if (!handles) registry.set(name, handles = new Set());
    const handle: PubSubSubscription = {
      unsubscribe: () => {
        inner.unsubscribe();
        handles!.delete(handle);
        if (handles!.size === 0 && registry.get(name) === handles) registry.delete(name);
      }
    };
    handles.add(handle);
    return handle;
  }

  /** Removes every listener under `name` (all names when omitted); returns how many. */
  private untrack(registry: Map<string, Set<PubSubSubscription>>, name?: string): number {
    const names = name === undefined ? [...registry.keys()] : [name];
    let removed = 0;
    for (const current of names) {
      for (const handle of [...registry.get(current) ?? []]) {
        handle.unsubscribe();
        removed++;
      }
    }
    return removed;
  }

  async pubsubChannels(pattern = "*"): Promise<string[]> {
    return this.pubsub.channelsList(pattern);
  }

  async pubsubNumsub(channel: string): Promise<number> {
    return this.pubsub.numsub(channel);
  }

  async startGrpcServer(options: GrpcServerOptions = {}): Promise<string> {
    if (!this.grpcServer) this.grpcServer = await createGrpcServer(this, options);
    return this.grpcServer.address;
  }

  async startRespServer(options: RespServerOptions = {}): Promise<string> {
    if (!this.respServer) this.respServer = await createRespServer(this, options);
    return this.respServer.address;
  }

  private validateTtl(ttl: number): number {
    if (!Number.isFinite(ttl) || ttl < 0) throw new RangeError("TTL must be a finite non-negative number of milliseconds");
    const expiresAt = Date.now() + ttl;
    if (!Number.isSafeInteger(Math.floor(expiresAt))) throw new RangeError("TTL exceeds the supported timestamp range");
    return Math.floor(expiresAt);
  }

  private decodePayload(payload: Buffer): any {
    if (payload[0] === 1) return Buffer.from(payload.subarray(1));
    if (payload[0] === 2) throw new LegacyEncryptedValueError();
    const data = payload[0] === 0 ? payload.subarray(1) : payload;
    const raw = data.toString("utf8");
    if (raw.startsWith("gcm:v1:")) throw new LegacyEncryptedValueError();
    if (raw.startsWith("ssdiskdb:bytes:")) return Buffer.from(raw.slice("ssdiskdb:bytes:".length), "base64");
    return deserialize(raw);
  }

  private encodePayload(value: any): Buffer {
    if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from([1]), value]);
    return Buffer.concat([Buffer.from([0]), Buffer.from(serialize(value), "utf8")]);
  }

  /**
   * Writes a string key. Resolves to 1, or 0 when `nx`/`xx` stopped the
   * write; with `get`, to the previous value (undefined if none) either way.
   */
  async set(key: string, value: any, options: SetOptions = {}): Promise<any> {
    const { ttl, nx, xx, keepTtl, get } = options;
    if ((nx && xx) || (keepTtl && ttl !== undefined)) throw new TypeError("ERR syntax error");
    const fullKey = this.getFullKey("s", key);
    const expiresAt = ttl === undefined ? undefined : this.validateTtl(ttl);
    return this.withKeyLock(fullKey, async () => {
      if (!nx && !xx && !keepTtl && !get) {
        await this.writeRecord(fullKey, this.encodePayload(value), expiresAt);
        return 1;
      }
      const record = await this.readLiveRecord(fullKey);
      const previous = get && record ? this.decodePayload(record.payload) : undefined;
      if ((nx && record) || (xx && !record)) return get ? previous : 0;
      await this.writeRecord(fullKey, this.encodePayload(value), keepTtl ? record?.expiresAt : expiresAt, record?.expiresAt);
      return get ? previous : 1;
    });
  }

  async setnx(key: string, value: any, options: SetOptions = {}): Promise<number> {
    const fullKey = this.getFullKey("s", key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (record) return 0;
      const expiresAt = options.ttl === undefined ? undefined : this.validateTtl(options.ttl);
      await this.writeRecord(fullKey, this.encodePayload(value), expiresAt);
      return 1;
    });
  }

  async getset(key: string, value: any, options: SetOptions = {}): Promise<any> {
    const fullKey = this.getFullKey("s", key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const previous = record ? this.decodePayload(record.payload) : undefined;
      const expiresAt = options.ttl === undefined ? undefined : this.validateTtl(options.ttl);
      await this.writeRecord(fullKey, this.encodePayload(value), expiresAt, record?.expiresAt);
      return previous;
    });
  }

  async append(key: string, value: string): Promise<number> {
    if (typeof value !== "string") throw new TypeError("APPEND value must be a string");
    const fullKey = this.getFullKey("s", key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : "";
      if (typeof current !== "string") throw new TypeError("WRONGTYPE Operation against a non-string key");
      const next = current + value;
      await this.writeRecord(fullKey, this.encodePayload(next), record?.expiresAt);
      return Buffer.byteLength(next, "utf8");
    });
  }

  async strlen(key: string): Promise<number> {
    const value = await this.get(key);
    if (value === undefined) return 0;
    if (typeof value !== "string") throw new TypeError("WRONGTYPE Operation against a non-string key");
    return Buffer.byteLength(value, "utf8");
  }

  async get(key: string): Promise<any> {
    const fullKey = this.getFullKey("s", key);
    if (!this.cache.isEnabled) {
      const record = await this.readRecord(fullKey);
      if (!record) return undefined;
      if (record.expiresAt !== undefined && record.expiresAt <= Date.now()) {
        return this.withKeyLock(fullKey, async () => {
          const live = await this.readLiveRecord(fullKey);
          return live ? this.decodePayload(live.payload) : undefined;
        });
      }
      this.metrics.recordRead(record.payload.length);
      return this.decodePayload(record.payload);
    }
    return this.withKeyLock(fullKey, async () => {
      const cached = this.cache.get(fullKey);
      if (cached) {
        this.metrics.recordCacheHit();
        return this.decodePayload(Buffer.from(cached.value));
      }
      this.metrics.recordCacheMiss();
      const record = await this.readLiveRecord(fullKey);
      if (!record) return undefined;
      this.metrics.recordRead(record.payload.length);
      this.cache.set(fullKey, { value: Buffer.from(record.payload), expiresAt: record.expiresAt });
      return this.decodePayload(record.payload);
    });
  }

  /**
   * Every storage key that can hold part of the logical key `key`: the one
   * record of each single-record kind (whether or not it exists) and every
   * field of a hash or sorted set of that name. Limited to `kinds` if given.
   */
  private async storageKeysOf(key: string, kinds: readonly string[] = DATA_PREFIXES): Promise<string[]> {
    const fullKeys: string[] = [];
    for (const kind of kinds) {
      if (kind === "h" || kind === "z") {
        const prefix = storageKey(kind, key);
        for await (const rawKey of this.db.keys({ gte: prefix, lte: `${prefix}￿` })) fullKeys.push(String(rawKey));
      } else {
        fullKeys.push(storageKey(kind, key));
      }
    }
    return fullKeys;
  }

  /** The storage kinds a `DelOptions.type` selects: every kind when it is omitted. */
  private kindsOfType(type: unknown): readonly string[] {
    if (type === undefined) return DATA_PREFIXES;
    const kind = DATA_PREFIXES.find((prefix) => KIND_TYPE_NAMES[prefix] === type);
    if (kind === undefined) {
      throw new TypeError(`Unknown key type ${JSON.stringify(type)}; expected one of ${Object.values(KIND_TYPE_NAMES).join(", ")}`);
    }
    return [kind];
  }

  /** True if the record exists and has not expired. Never deletes, so it needs no lock. */
  private async hasLiveRecord(fullKey: string): Promise<boolean> {
    const record = await this.readRecord(fullKey);
    return record !== undefined && (record.expiresAt === undefined || record.expiresAt > Date.now());
  }

  /**
   * Deletes the logical key `key` whatever its kind (a string, every field of
   * a hash or sorted set, a list, a set, ...), or with `options.type` only that
   * type of it. 1 if anything live was removed.
   */
  async del(key: string, options: DelOptions = {}): Promise<number> {
    const fullKeys = await this.storageKeysOf(key, this.kindsOfType(options?.type));
    return this.withKeyLocks(fullKeys, async () => {
      let removed = 0;
      for (const fullKey of fullKeys) removed += await this.removeLiveRecord(fullKey);
      return removed > 0 ? 1 : 0;
    });
  }

  async unlink(key: string, options: DelOptions = {}): Promise<number> {
    return this.del(key, options);
  }

  /** True if the key exists as any type. */
  async exists(key: string): Promise<boolean> {
    return (await this.type(key)) !== "none";
  }

  /**
   * Milliseconds until the key is gone: until its last record expires (for a
   * hash or sorted set, its last field). -1 if any part never expires, -2 if
   * the key does not exist. pttl() is the same.
   */
  async ttl(key: string): Promise<number> {
    const now = Date.now();
    let remaining = -2;
    for (const record of await this.readRecords(await this.storageKeysOf(key))) {
      if (!record || (record.expiresAt !== undefined && record.expiresAt <= now)) continue;
      if (record.expiresAt === undefined) return -1;
      remaining = Math.max(remaining, record.expiresAt - now);
    }
    return remaining;
  }

  /** Expires the whole key, of any type, after `ttl` milliseconds. False if it does not exist. */
  async expire(key: string, ttl: number): Promise<boolean> {
    return (await this.setKeyExpiry(key, this.validateTtl(ttl))) > 0;
  }

  /**
   * Gives every live record of `key` the expiry `expiresAt`, or with undefined
   * removes it. Resolves to how many records changed.
   */
  private async setKeyExpiry(key: string, expiresAt: number | undefined): Promise<number> {
    const fullKeys = await this.storageKeysOf(key);
    return this.withKeyLocks(fullKeys, async () => {
      let changed = 0;
      for (const fullKey of fullKeys) {
        const record = await this.readLiveRecord(fullKey);
        if (!record || (expiresAt === undefined && record.expiresAt === undefined)) continue;
        await this.writeRecord(fullKey, record.payload, expiresAt, record.expiresAt);
        changed++;
      }
      return changed;
    });
  }

  async expireat(key: string, timestampMs: number): Promise<boolean> {
    if (!Number.isFinite(timestampMs) || !Number.isSafeInteger(timestampMs)) {
      throw new RangeError("Expiration timestamp must be a safe integer");
    }
    if (timestampMs <= Date.now()) return (await this.del(key)) > 0;
    return this.expire(key, timestampMs - Date.now());
  }

  async pexpire(key: string, ttl: number): Promise<boolean> {
    return this.expire(key, ttl);
  }

  async pttl(key: string): Promise<number> {
    return this.ttl(key);
  }

  /** Removes the expiry of every part of the key. True if any part had one. */
  async persist(key: string): Promise<boolean> {
    return (await this.setKeyExpiry(key, undefined)) > 0;
  }

  async type(key: string): Promise<string> {
    const now = Date.now();
    for (const kind of DATA_PREFIXES) {
      const fullKey = storageKey(kind, key);
      if (kind === "h" || kind === "z") {
        for await (const [, rawValue] of this.db.iterator({ gte: fullKey, lte: `${fullKey}￿`, valueEncoding: "buffer" } as any)) {
          const record = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
          if (record.expiresAt === undefined || record.expiresAt > now) return KIND_TYPE_NAMES[kind];
        }
      } else if (await this.hasLiveRecord(fullKey)) {
        return KIND_TYPE_NAMES[kind];
      }
    }
    return "none";
  }

  /**
   * Moves the key, every type of it, to `newKey`, keeping expiries. Whatever
   * `newKey` held before is deleted first, as with Redis RENAME.
   */
  async rename(key: string, newKey: string): Promise<void> {
    if (key === newKey) return;
    const sources = await this.storageKeysOf(key);
    const destinations = await this.storageKeysOf(newKey);
    const target = (fullKey: string): string => {
      const parsed = parseStorageKey(fullKey)!;
      return storageKey(parsed.kind, newKey, parsed.field);
    };
    const touched = [...sources, ...destinations, ...sources.map(target)];
    await this.withKeyLocks(touched, async () => {
      const live: Array<[string, { payload: Buffer; expiresAt?: number }]> = [];
      for (const fullKey of sources) {
        const record = await this.readLiveRecord(fullKey);
        if (record) live.push([fullKey, record]);
      }
      // A caller mistake, not a fault: RangeError lets gRPC and HTTP report the message instead of hiding it.
      if (live.length === 0) throw new RangeError("ERR no such key");
      const batch = this.db.batch();
      for (const fullKey of destinations) {
        const record = await this.readRecord(fullKey);
        if (!record) continue;
        batch.del(fullKey);
        if (record.expiresAt !== undefined) batch.del(ttlIndexKey(record.expiresAt, fullKey));
      }
      for (const [fullKey, record] of live) {
        const moved = target(fullKey);
        const encoded = encodeRecord(record.payload, record.expiresAt);
        batch.del(fullKey);
        if (record.expiresAt !== undefined) batch.del(ttlIndexKey(record.expiresAt, fullKey));
        batch.put(moved, encoded as any, { valueEncoding: "buffer" } as any);
        if (record.expiresAt !== undefined) batch.put(ttlIndexKey(record.expiresAt, moved), "", { valueEncoding: "utf8" } as any);
        this.metrics.recordWrite(encoded.length);
      }
      await batch.write();
      for (const fullKey of touched) this.cache.invalidate(fullKey);
    });
  }

  async renamenx(key: string, newKey: string): Promise<boolean> {
    if (key === newKey) return false;
    if (await this.exists(newKey)) return false;
    await this.rename(key, newKey);
    return true;
  }

  private globToRegExp(pattern: string): RegExp {
    let source = "";
    for (let i = 0; i < pattern.length; i++) {
      const char = pattern[i];
      if (char === "*") source += ".*";
      else if (char === "?") source += ".";
      else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${source}$`);
  }

  /**
   * Every live logical key whose name starts with `namePrefix`, across all
   * data kinds, each once (a hash is one key, not one per field).
   */
  private async listLogicalKeys(namePrefix: string): Promise<string[]> {
    const names = new Set<string>();
    const now = Date.now();
    for (const kind of DATA_PREFIXES) {
      const prefix = storagePrefix(kind, namePrefix);
      for await (const [rawKey, rawValue] of this.db.iterator({ gte: prefix, lte: `${prefix}\uffff`, valueEncoding: "buffer" } as any)) {
        const parsed = parseStorageKey(String(rawKey));
        if (!parsed || names.has(parsed.name) || !parsed.name.startsWith(namePrefix)) continue;
        const record = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
        if (record.expiresAt !== undefined && record.expiresAt <= now) continue;
        names.add(parsed.name);
      }
    }
    return [...names];
  }

  /**
   * Keys under a logical-name prefix (returned without it) that match a glob
   * pattern. A namespaced client lists its keys with its namespace prefix.
   */
  async keysUnder(namePrefix: string, pattern: string = "*"): Promise<string[]> {
    const matcher = this.globToRegExp(pattern);
    return (await this.listLogicalKeys(namePrefix))
      .map((name) => name.slice(namePrefix.length))
      .filter((key) => matcher.test(key));
  }

  /** Keys of the local keyspace; remote servers' namespaces are not listed. */
  async keys(pattern: string = "*"): Promise<string[]> {
    return (await this.keysUnder("", pattern)).filter((key) => splitNamespace(key).server === "Local");
  }

  async randomkey(): Promise<string | undefined> {
    const keys = await this.keys();
    return keys.length === 0 ? undefined : keys[Math.floor(Math.random() * keys.length)];
  }

  async dbsize(): Promise<number> {
    return (await this.keys()).length;
  }

  async flushall(): Promise<void> {
    return this.flush();
  }

  /**
   * Adds `num` to an integer counter (missing counts as 0). Non-integer
   * amounts, non-integer stored values and results beyond the safe integer
   * range are errors, and leave the stored value unchanged.
   */
  async incr(key: string, num: number = 1): Promise<number> {
    assertSafeInteger(num);
    const fullKey = this.getFullKey("s", key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? storedInteger(this.decodePayload(record.payload)) : 0;
      const next = current + num;
      if (!Number.isSafeInteger(next)) throw new RangeError("ERR increment or decrement would overflow");
      await this.writeRecord(fullKey, this.encodePayload(next), record?.expiresAt);
      return next;
    });
  }

  async incrby(key: string, num: number): Promise<number> {
    return this.incr(key, assertSafeInteger(num));
  }

  async decr(key: string, num: number = 1): Promise<number> {
    return this.incr(key, -assertSafeInteger(num));
  }

  async decrby(key: string, num: number): Promise<number> {
    return this.incr(key, -assertSafeInteger(num));
  }

  async hset(name: string, key: string, value: any, options: SetOptions = {}): Promise<any> {
    const fullKey = this.getFullKey("h", name, key);
    const expiresAt = options.ttl === undefined ? undefined : this.validateTtl(options.ttl);
    return this.withKeyLock(fullKey, async () => {
      await this.writeRecord(fullKey, this.encodePayload(value), expiresAt);
      return 1;
    });
  }

  async hget(name: string, key: string): Promise<any> {
    const fullKey = this.getFullKey("h", name, key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (!record) return undefined;
      this.metrics.recordRead(record.payload.length);
      this.cache.set(fullKey, { value: Buffer.from(record.payload), expiresAt: record.expiresAt });
      return this.decodePayload(record.payload);
    });
  }

  /** Deletes one hash field: 1 if it existed, otherwise 0. */
  async hdel(name: string, key: string): Promise<any> {
    const fullKey = this.getFullKey("h", name, key);
    return this.withKeyLock(fullKey, () => this.removeLiveRecord(fullKey));
  }

  async hgetall(name: string): Promise<Record<string, any>> {
    const prefix = storageKey("h", name);
    const result: Record<string, any> = {};
    for await (const [rawKey, rawValue] of this.db.iterator({ gte: prefix, lte: `${prefix}\uffff`, valueEncoding: "buffer" } as any)) {
      const fullKey = String(rawKey);
      const record = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (record.expiresAt !== undefined && record.expiresAt <= Date.now()) continue;
      result[fullKey.substring(prefix.length)] = this.decodePayload(record.payload);
    }
    return result;
  }

  async hmget(name: string, fields: string[]): Promise<any[]> {
    return Promise.all(fields.map((field) => this.hget(name, field)));
  }

  async hmset(name: string, values: Record<string, any>, options: SetOptions = {}): Promise<number> {
    let count = 0;
    for (const [field, value] of Object.entries(values)) {
      await this.hset(name, field, value, options);
      count++;
    }
    return count;
  }

  async hexists(name: string, key: string): Promise<boolean> {
    return (await this.hget(name, key)) !== undefined;
  }

  async hlen(name: string): Promise<number> {
    return Object.keys(await this.hgetall(name)).length;
  }

  async hkeys(name: string): Promise<string[]> {
    return Object.keys(await this.hgetall(name));
  }

  async hvals(name: string): Promise<any[]> {
    return Object.values(await this.hgetall(name));
  }

  async hincrby(name: string, key: string, amount: number): Promise<number> {
    assertSafeInteger(amount);
    const fullKey = this.getFullKey("h", name, key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const next = (record ? storedInteger(this.decodePayload(record.payload)) : 0) + amount;
      if (!Number.isSafeInteger(next)) throw new RangeError("Hash increment exceeds the safe integer range");
      await this.writeRecord(fullKey, this.encodePayload(next), record?.expiresAt);
      return next;
    });
  }

  async zset(name: string, key: string, score: number, options: SetOptions = {}): Promise<any> {
    if (typeof score !== "number" || !Number.isFinite(score)) throw new TypeError("ERR value is not a valid float");
    const fullKey = this.getFullKey("z", name, key);
    const expiresAt = options.ttl === undefined ? undefined : this.validateTtl(options.ttl);
    return this.withKeyLock(fullKey, async () => {
      await this.writeRecord(fullKey, this.encodePayload(score), expiresAt);
      return 1;
    });
  }

  async zget(name: string, key: string): Promise<any> {
    const fullKey = this.getFullKey("z", name, key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (!record) return undefined;
      this.metrics.recordRead(record.payload.length);
      this.cache.set(fullKey, { value: Buffer.from(record.payload), expiresAt: record.expiresAt });
      return this.decodePayload(record.payload);
    });
  }

  /** Deletes one sorted-set member: 1 if it existed, otherwise 0. */
  async zdel(name: string, key: string): Promise<any> {
    const fullKey = this.getFullKey("z", name, key);
    return this.withKeyLock(fullKey, () => this.removeLiveRecord(fullKey));
  }

  async zrem(name: string, key: string): Promise<number> {
    const fullKey = this.getFullKey("z", name, key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (!record) return 0;
      await this.db.del(fullKey);
      this.cache.invalidate(fullKey);
      this.metrics.recordDelete();
      return 1;
    });
  }

  private async zentries(name: string): Promise<Array<{ member: string; score: number }>> {
    const prefix = storageKey("z", name);
    const entries: Array<{ member: string; score: number }> = [];
    for await (const [rawKey, rawValue] of this.db.iterator({ gte: prefix, lte: `${prefix}\uffff`, valueEncoding: "buffer" } as any)) {
      const record = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (record.expiresAt !== undefined && record.expiresAt <= Date.now()) continue;
      const score = this.decodePayload(record.payload);
      if (typeof score === "number" && Number.isFinite(score)) {
        entries.push({ member: String(rawKey).substring(prefix.length), score });
      }
    }
    entries.sort((a, b) => a.score - b.score || a.member.localeCompare(b.member));
    return entries;
  }

  async zrange(name: string, start: number, stop: number): Promise<string[]> {
    if (!Number.isInteger(start) || !Number.isInteger(stop)) throw new RangeError("ZRANGE offsets must be integers");
    const entries = await this.zentries(name);
    const normalize = (offset: number) => offset < 0 ? Math.max(entries.length + offset, 0) : offset;
    const from = normalize(start);
    const to = normalize(stop);
    if (stop < 0) {
      const end = entries.length + stop;
      if (end < 0) return [];
      return entries.slice(from, end + 1).map((entry) => entry.member);
    }
    return entries.slice(from, to + 1).map((entry) => entry.member);
  }

  async zrank(name: string, key: string): Promise<number | undefined> {
    const entries = await this.zentries(name);
    const index = entries.findIndex((entry) => entry.member === key);
    return index < 0 ? undefined : index;
  }

  async zscore(name: string, key: string): Promise<number | undefined> {
    const value = await this.zget(name, key);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }

  async zcard(name: string): Promise<number> {
    return (await this.zentries(name)).length;
  }

  async lpush(name: string, values: any[]): Promise<number> {
    const fullKey = `l:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : [];
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
      const next = [...current];
      for (const value of values) next.unshift(value);
      await this.writeRecord(fullKey, this.encodePayload(next), record?.expiresAt);
      return next.length;
    });
  }

  async rpush(name: string, values: any[]): Promise<number> {
    const fullKey = `l:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : [];
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
      const next = [...current, ...values];
      await this.writeRecord(fullKey, this.encodePayload(next), record?.expiresAt);
      return next.length;
    });
  }

  async lpop(name: string): Promise<any> {
    const fullKey = `l:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (!record) return undefined;
      const current = this.decodePayload(record.payload);
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
      if (current.length === 0) {
        await this.db.del(fullKey);
        return undefined;
      }
      const [value, ...next] = current;
      if (next.length === 0) await this.db.del(fullKey);
      else await this.writeRecord(fullKey, this.encodePayload(next), record.expiresAt);
      return value;
    });
  }

  async rpop(name: string): Promise<any> {
    const fullKey = `l:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (!record) return undefined;
      const current = this.decodePayload(record.payload);
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
      if (current.length === 0) {
        await this.db.del(fullKey);
        return undefined;
      }
      const value = current[current.length - 1];
      const next = current.slice(0, -1);
      if (next.length === 0) await this.db.del(fullKey);
      else await this.writeRecord(fullKey, this.encodePayload(next), record.expiresAt);
      return value;
    });
  }

  async lrange(name: string, start: number, stop: number): Promise<any[]> {
    if (!Number.isInteger(start) || !Number.isInteger(stop)) throw new RangeError("LRANGE offsets must be integers");
    const record = await this.readLiveRecord(`l:${name}`);
    if (!record) return [];
    const current = this.decodePayload(record.payload);
    if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
    const normalize = (offset: number) => offset < 0 ? current.length + offset : offset;
    const from = normalize(start);
    const end = normalize(stop);
    if (from >= current.length || end < 0 || end < from) return [];
    return current.slice(Math.max(0, from), Math.min(current.length, end + 1));
  }

  async llen(name: string): Promise<number> {
    const record = await this.readLiveRecord(`l:${name}`);
    if (!record) return 0;
    const current = this.decodePayload(record.payload);
    if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
    return current.length;
  }

  async lindex(name: string, index: number): Promise<any> {
    if (!Number.isInteger(index)) throw new RangeError("LINDEX index must be an integer");
    const record = await this.readLiveRecord(`l:${name}`);
    if (!record) return undefined;
    const current = this.decodePayload(record.payload);
    if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-list key");
    const position = index < 0 ? current.length + index : index;
    return position >= 0 && position < current.length ? current[position] : undefined;
  }

  private setMemberKey(value: any): string {
    return typeof value === "string" ? value : JSON.stringify(value);
  }

  async sadd(name: string, values: any[]): Promise<number> {
    const fullKey = `st:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : [];
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-set key");
      const members = new Map<string, any>();
      for (const member of current) members.set(this.setMemberKey(member), member);
      let added = 0;
      for (const value of values) {
        const memberKey = this.setMemberKey(value);
        if (!members.has(memberKey)) {
          members.set(memberKey, value);
          added++;
        }
      }
      await this.writeRecord(fullKey, this.encodePayload([...members.values()]), record?.expiresAt);
      return added;
    });
  }

  async srem(name: string, values: any[]): Promise<number> {
    const fullKey = `st:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      if (!record) return 0;
      const current = this.decodePayload(record.payload);
      if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-set key");
      const removals = new Set(values.map((value) => this.setMemberKey(value)));
      const next = current.filter((member) => !removals.has(this.setMemberKey(member)));
      let removed = current.length - next.length;
      if (next.length === 0) await this.db.del(fullKey);
      else await this.writeRecord(fullKey, this.encodePayload(next), record.expiresAt);
      return removed;
    });
  }

  async smembers(name: string): Promise<any[]> {
    const record = await this.readLiveRecord(`st:${name}`);
    if (!record) return [];
    const current = this.decodePayload(record.payload);
    if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-set key");
    return current;
  }

  async sismember(name: string, value: any): Promise<boolean> {
    const record = await this.readLiveRecord(`st:${name}`);
    if (!record) return false;
    const current = this.decodePayload(record.payload);
    if (!Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a non-set key");
    const memberKey = this.setMemberKey(value);
    return current.some((member) => this.setMemberKey(member) === memberKey);
  }

  async scard(name: string): Promise<number> {
    return (await this.smembers(name)).length;
  }

  async getAllKeys(): Promise<{ key: string; value: any }[]> {
    const list: { key: string; value: any }[] = [];
    for await (const [key, value] of this.db.iterator({ valueEncoding: "buffer" } as any)) {
      if (!key.startsWith("config:") && !key.startsWith("ttl/")) {
        const record = decodeRecord(Buffer.isBuffer(value) ? value : Buffer.from(String(value)));
        if (record.expiresAt !== undefined && record.expiresAt <= Date.now()) continue;
        list.push({ key, value: this.decodePayload(record.payload) });
      }
    }
    return list;
  }

  async getAllKeysPage(options: KeyPageOptions = {}): Promise<KeyPageResult> {
    const limit = options.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new RangeError("Key page limit must be an integer from 1 to 500");
    }
    if (options.cursor !== undefined && options.cursor !== null && typeof options.cursor !== "string") {
      throw new TypeError("Key page cursor must be a string");
    }
    if (options.search !== undefined && typeof options.search !== "string") {
      throw new TypeError("Key page search must be a string");
    }
    if (options.type !== undefined && typeof options.type !== "string") {
      throw new TypeError("Key page type must be a string");
    }
    if (options.namespace !== undefined && typeof options.namespace !== "string") {
      throw new TypeError("Key page namespace must be a string");
    }

    const search = options.search?.toLocaleLowerCase();
    const entries: Array<{ key: string; value: any }> = [];
    let lastKey: string | null = null;
    let hasMore = false;
    const now = Date.now();
    const iterator = this.db.iterator({
      ...(options.cursor ? { gt: options.cursor } : { gte: "" }),
      keys: true,
      values: true,
      valueEncoding: "buffer"
    } as any);

    for await (const [rawKey, rawValue] of iterator) {
      const key = String(rawKey);
      if (key.startsWith("config:") || key.startsWith("ttl/")) continue;
      // Match the stored key and its readable form, so "app:" finds the hash "app:user" (stored as h:app%3Auser:...).
      if (search && !key.toLocaleLowerCase().includes(search) && !readableStorageKey(key).toLocaleLowerCase().includes(search)) continue;

      const parts = key.split(":");
      const prefix = parts[0];
      const keyType = ({
        s: "string",
        h: "hash",
        z: "zset",
        l: "list",
        st: "set",
        pf: "exact-set",
        geo: "geospatial",
        x: "stream",
        json: "json"
      } as Record<string, string>)[prefix] ?? "unknown";
      if (options.type && options.type !== keyType) continue;

      const parsedKey = parseStorageKey(key);
      const namespace = parsedKey ? splitNamespace(parsedKey.name).server : "Local";
      if (options.namespace && options.namespace !== "all" && options.namespace !== namespace) continue;

      const record = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (record.expiresAt !== undefined && record.expiresAt <= now) continue;
      if (entries.length === limit) {
        hasMore = true;
        break;
      }
      entries.push({ key, value: this.decodePayload(record.payload) });
      lastKey = key;
    }

    return { cursor: hasMore ? lastKey : null, entries };
  }

  async flush(): Promise<void> {
    const batch = this.db.batch();
    for await (const key of this.db.keys()) {
      if (!key.startsWith("config:")) {
        batch.del(key);
      }
    }
    await batch.write();
    this.cache.clear();
  }

  async flushNamespace(serverId: string): Promise<void> {
    const prefixes = DATA_PREFIXES.map((kind) => storagePrefix(kind, serverNamespacePrefix(serverId)));
    const dataKeys = new Set<string>();
    for (const prefix of prefixes) {
      for await (const key of this.db.keys({ gte: prefix, lte: `${prefix}\uffff` })) dataKeys.add(String(key));
    }
    const batch = this.db.batch();
    for (const key of dataKeys) {
      batch.del(key);
      this.cache.invalidate(key);
    }
    for await (const indexKey of this.db.keys({ gte: "ttl/", lte: "ttl/\uffff" })) {
      const key = String(indexKey);
      const slash = key.indexOf("/", 4);
      if (slash >= 0 && dataKeys.has(key.substring(slash + 1))) batch.del(key);
    }
    await batch.write();
  }

  /**
   * SQLite store for accounts, allowed servers, sessions, and the local control
   * endpoint. It lives in the database folder and can be opened by other
   * processes (such as the CLI) while this one holds the LevelDB lock.
   */
  get config(): ConfigStore {
    if (!this.configStore) throw new Error("Configuration store is not available for this client");
    return this.configStore;
  }

  async setCredentials(username: string, passwordHash: string): Promise<void> {
    this.config.setAdmin(username, passwordHash);
  }

  /**
   * Returns the dashboard admin account. There is no built-in account: until
   * one is created (CLI `credentials`, SSDISKDB_USERNAME/PASSWORD, or the
   * dashboard setup page) both fields are empty strings.
   */
  async getCredentials(): Promise<{ username: string; passwordHash: string }> {
    return this.config.getAdmin() ?? { username: "", passwordHash: "" };
  }

  async startDashboard(port: number = 8971, tls?: DashboardTlsOptions): Promise<void> {
    if (this.dashboardServer) {
      return;
    }
    this.dashboardServer = await startDashboardServer(this, port, () => this.getCredentials(), tls);
  }

  /**
   * Starts the loopback control channel that lets the CLI run data commands
   * while this process holds the database open. Returns its port.
   */
  async startControlServer(): Promise<number> {
    if (!this.controlServer) this.controlServer = await startControlServer(this, this.config);
    return this.controlServer.endpoint.port;
  }

  /** One-time token for the dashboard's first-run account setup page, if setup is still pending. */
  getDashboardSetupToken(): string | undefined {
    return this.dashboardServer?.getSetupToken?.();
  }

  async close(): Promise<void> {
    if (this.respServer) {
      await this.respServer.close();
      this.respServer = undefined;
    }
    if (this.grpcServer) {
      await this.grpcServer.close();
      this.grpcServer = undefined;
    }
    if (this.controlServer) {
      await this.controlServer.close();
      this.controlServer = undefined;
    }
    await this.ttlEngine.stop();
    if (this.dashboardServer) {
      await this.dashboardServer.close();
      this.dashboardServer = undefined;
    }
    await this.db.close();
    if (this.configStore) {
      this.configStore.close();
      this.configStore = undefined;
    }
  }
}

class LocalSSDBClient extends DatabaseCore {}

/** Thrown when a record was written by the removed client-side encryption feature. */
export class LegacyEncryptedValueError extends Error {
  constructor() {
    super(
      "This value was written with client-side encryption, which SSDiskDB no longer supports. " +
      "Read it with @manojgowdain/ssdiskdb 0.3.x using its encryption key and write it back without encryption."
    );
    this.name = "LegacyEncryptedValueError";
  }
}

/**
 * Moves accounts and allowed servers that older versions kept in LevelDB
 * (`config:*` keys) into the SQLite configuration store, once. Entries that
 * already exist in SQLite win. Legacy keys are deleted after being copied.
 * `config:format:*` keys are 0.4's own storage-format markers, not legacy
 * configuration, and are left alone.
 */
async function importLegacyLevelConfig(db: Level<string, string>, config: ConfigStore): Promise<void> {
  if (config.getMeta("legacy_leveldb_config_imported")) return;
  let legacyUsername: string | undefined;
  let legacyPasswordHash: string | undefined;
  const legacyKeys: string[] = [];
  for await (const [rawKey, rawValue] of db.iterator({ gte: "config:", lte: "config:￿" })) {
    const key = String(rawKey);
    if (key.startsWith("config:format:")) continue;
    const value = String(rawValue);
    legacyKeys.push(key);
    try {
      if (key === "config:username") legacyUsername = value;
      else if (key === "config:password") legacyPasswordHash = value;
      else if (key.startsWith("config:server:")) {
        const address = key.substring("config:server:".length);
        const data = JSON.parse(value);
        if (address && typeof data.apiKey === "string" && data.apiKey && !config.getServer(address)) {
          config.upsertServer(address, {
            legacy: true,
            apiKey: data.apiKey,
            status: data.status === "blocked" ? "blocked" : "allowed",
            registeredAt: Number.isFinite(data.registeredAt) ? data.registeredAt : Date.now()
          });
        }
      } else if (key.startsWith("config:subaccount:")) {
        const username = key.substring("config:subaccount:".length);
        const data = JSON.parse(value);
        if (username && typeof data.passwordHash === "string" && !config.getSubaccount(username)) {
          config.upsertSubaccount(username, data.passwordHash, data.role === "senior" ? "senior" : "junior",
            Number.isFinite(data.createdAt) ? data.createdAt : Date.now());
        }
      }
    } catch {
      // A malformed legacy record is skipped rather than blocking startup.
    }
  }
  // Older versions used the username "manoj" when only a password was stored.
  // A database that never stored a password relied on the shared default
  // account, which is intentionally not carried over: the owner must create one.
  if (legacyPasswordHash && !config.getAdmin()) {
    config.setAdmin(legacyUsername || "manoj", legacyPasswordHash);
  }
  if (legacyKeys.length > 0) {
    const batch = db.batch();
    for (const key of legacyKeys) batch.del(key);
    await batch.write();
  }
  config.setMeta("legacy_leveldb_config_imported", String(Date.now()));
}

/**
 * Versions before 0.4 put a remote server's raw ID in its key prefix
 * (`s:client:::1:k`), so an ID containing ':' could be read as a shorter ID
 * plus part of a key. IDs with ':' or '%' are now percent-encoded
 * (see serverNamespacePrefix); this renames their keys and TTL index entries
 * once. Longest address first, so `fe80::1:2` claims its keys before
 * `fe80::1` can.
 */
async function migrateNamespacePrefixes(db: Level<string, string>, config: ConfigStore): Promise<void> {
  if (config.getMeta("namespace_prefix_v2")) return;
  const addresses = config.listServers()
    .map((server) => server.address)
    .filter((address) => /[:%]/.test(address))
    .sort((a, b) => b.length - a.length);
  const renames = new Map<string, string>();
  for (const address of addresses) {
    for (const kind of DATA_PREFIXES) {
      const legacyPrefix = `${kind}:client:${address}:`;
      const currentPrefix = `${kind}:${serverNamespacePrefix(address)}`;
      for await (const rawKey of db.keys({ gte: legacyPrefix, lte: `${legacyPrefix}\uffff` })) {
        const key = String(rawKey);
        if (!renames.has(key)) renames.set(key, currentPrefix + key.substring(legacyPrefix.length));
      }
    }
  }
  await renameStorageKeys(db, renames);
  config.setMeta("namespace_prefix_v2", String(Date.now()));
}

/**
 * Moves records (and their TTL index entries) to new storage keys in one
 * batch, together with any `markers` (key, value) to write atomically with it.
 */
async function renameStorageKeys(
  db: Level<string, string>,
  renames: Map<string, string>,
  markers: Array<[string, string]> = []
): Promise<void> {
  if (renames.size === 0 && markers.length === 0) return;
  const batch = db.batch();
  for (const [key, value] of markers) batch.put(key, value, { valueEncoding: "utf8" } as any);
  for (const [from, to] of renames) {
    const value = await db.get(from, { valueEncoding: "buffer" } as any);
    if (value === undefined) continue;
    batch.del(from);
    batch.put(to, value as any, { valueEncoding: "buffer" } as any);
  }
  for await (const rawKey of db.keys({ gte: "ttl/", lt: "ttl0" })) {
    const key = String(rawKey);
    const secondSlash = key.indexOf("/", 4);
    const next = secondSlash < 0 ? undefined : renames.get(key.substring(secondSlash + 1));
    if (next === undefined) continue;
    batch.del(key);
    batch.put(key.substring(0, secondSlash + 1) + next, "", { valueEncoding: "utf8" } as any);
  }
  await batch.write();
}

/**
 * 0.3 stored hash fields and sorted-set members as `h:<name>:<field>`, so a
 * name containing ':' could not be told apart from a field. 0.4 escapes the
 * name (storageKey). Each 0.3 key is split at its LAST ':' (0.3 itself read
 * fields that way), rewritten once, and every key whose name holds a ':' is
 * listed in ssdiskdb-migration-field-keys.json in the database folder, so its
 * owner can check the split.
 *
 * Running it on 0.4 keys would corrupt them, so "done" is also recorded in
 * LevelDB itself (FIELD_KEYS_MARKER, written in the same batch as the renames):
 * losing the SQLite config file, or a crash before its meta is written, cannot
 * make it run twice. `config:` keys survive flush() and are never listed.
 */
const FIELD_KEYS_MARKER = "config:format:field_keys_v2";

async function migrateFieldKeys(db: Level<string, string>, config: ConfigStore, storagePath: string): Promise<void> {
  const marked = (await db.get(FIELD_KEYS_MARKER, { valueEncoding: "utf8" } as any)) !== undefined;
  if (marked || config.getMeta("field_keys_v2")) {
    if (!marked) await db.put(FIELD_KEYS_MARKER, String(Date.now()), { valueEncoding: "utf8" } as any);
    if (!config.getMeta("field_keys_v2")) config.setMeta("field_keys_v2", String(Date.now()));
    return;
  }
  const renames = new Map<string, string>();
  const report: Array<{ from: string; to: string; name: string; field: string }> = [];
  for (const kind of ["h", "z"]) {
    for await (const rawKey of db.keys({ gte: `${kind}:`, lte: `${kind}:\uffff` })) {
      const key = String(rawKey);
      const rest = key.substring(kind.length + 1);
      const split = rest.lastIndexOf(":");
      if (split < 0) continue;
      const name = rest.substring(0, split);
      const field = rest.substring(split + 1);
      const next = `${kind}:${escapeKeyName(name)}:${field}`;
      if (next !== key) renames.set(key, next);
      if (splitNamespace(name).key.includes(":")) report.push({ from: key, to: next, name, field });
    }
  }
  await renameStorageKeys(db, renames, [[FIELD_KEYS_MARKER, String(Date.now())]]);
  if (report.length > 0) {
    const fs = await import("node:fs");
    const path = await import("node:path");
    fs.writeFileSync(
      path.join(storagePath, "ssdiskdb-migration-field-keys.json"),
      `${JSON.stringify({ migratedAt: new Date().toISOString(), note: "0.3 hash/sorted-set keys whose name contains ':' were split at the last ':'.", keys: report }, null, 2)}\n`
    );
  }
  config.setMeta("field_keys_v2", String(Date.now()));
}

class RemoteSSDiskDBClient implements SSDiskDBClient {
  public remoteUrl: string;
  public apiKey: string;
  public serverId: string;
  private heartbeatInterval?: ReturnType<typeof setInterval>;
  private dashboardServer?: DashboardServer;

  constructor(remoteUrl: string, apiKey: string, serverId: string) {
    this.remoteUrl = remoteUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.serverId = serverId;
  }

  async handshake(): Promise<void> {
    try {
      const res = await fetch(`${this.remoteUrl}/api/handshake`, {
        method: "GET",
        headers: {
          "X-API-Key": this.apiKey,
          "X-Server-Id": this.serverId
        }
      });
      if (res.status === 403) {
        throw new Error(`Forbidden: Invalid API Key or Server ID ("${this.serverId}")`);
      }
      if (!res.ok) {
        throw new Error(`Handshake failed: Server returned ${res.status}`);
      }
      this.startHeartbeat();
    } catch (err: any) {
      if (err.message.includes("Forbidden") || err.message.includes("Handshake")) {
        throw err;
      }
      throw new Error(`Connection check failed: Central server is unreachable at ${this.remoteUrl} (${err.message})`);
    }
  }

  private startHeartbeat() {
    this.sendHeartbeat().catch(err => {
      console.error(`[SSDiskDB Client] Initial heartbeat failed: ${err.message}`);
    });
    this.heartbeatInterval = setInterval(() => {
      this.sendHeartbeat().catch(err => {
        console.error(`[SSDiskDB Client] Periodic heartbeat failed: ${err.message}`);
      });
    }, 10000);
  }

  private async sendHeartbeat(): Promise<void> {
    try {
      const res = await fetch(`${this.remoteUrl}/api/heartbeat`, {
        method: "POST",
        headers: {
          "X-API-Key": this.apiKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ serverId: this.serverId })
      });
      if (res.status === 403) {
        console.warn(`[SSDiskDB Client] WARNING: This client server ("${this.serverId}") is not authorized/registered on the central cache server.`);
      } else if (!res.ok) {
        const text = await res.text();
        console.warn(`[SSDiskDB Client] Heartbeat server error: ${text}`);
      }
    } catch (err: any) {
      console.warn(`[SSDiskDB Client] Heartbeat network error: ${err.message}`);
    }
  }

  private async request(action: string, args: any[]): Promise<any> {
    const res = await fetch(`${this.remoteUrl}/api/rpc`, {
      method: "POST",
      headers: {
        "X-API-Key": this.apiKey,
        "X-Server-Id": this.serverId,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action, args: toWire(args), wire: 2 })
    });

    if (res.status === 403) {
      throw new Error(`Connection Forbidden: This client server ("${this.serverId}") is not authorized/registered on the central cache server.`);
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`RPC server error: ${text}`);
    }

    const json = await res.json();
    return fromWire(json.result);
  }

  async set(key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.request("set", [key, value, options]);
  }

  async get(key: string): Promise<any> {
    return this.request("get", [key]);
  }

  async del(key: string, options?: DelOptions): Promise<any> {
    return this.request("del", options === undefined ? [key] : [key, options]);
  }

  async exists(key: string): Promise<boolean> {
    return this.request("exists", [key]);
  }

  async expire(key: string, ttl: number): Promise<boolean> {
    return this.request("expire", [key, ttl]);
  }

  async ttl(key: string): Promise<number> {
    return this.request("ttl", [key]);
  }

  async persist(key: string): Promise<boolean> {
    return this.request("persist", [key]);
  }

  async mget(keys: string[]): Promise<any[]> {
    return this.request("mget", [keys]);
  }

  async mset(entries: MSetEntry[]): Promise<number> {
    return this.request("mset", [entries]);
  }

  async mdelete(keys: string[]): Promise<number> {
    return this.request("mdelete", [keys]);
  }

  async batch(operations: BatchOperation[]): Promise<number> {
    return this.request("batch", [operations]);
  }

  async scan(options: ScanOptions = {}): Promise<ScanResult> {
    return this.request("scan", [options]);
  }

  async *streamScan(options: ScanOptions = {}): AsyncIterable<{ key: string; value: any }> {
    let cursor = options.cursor ?? undefined;
    while (true) {
      const page = await this.scan({ ...options, cursor });
      for (const entry of page.entries) yield entry;
      if (!page.cursor) return;
      cursor = page.cursor;
    }
  }

  async stats(): Promise<StatsSnapshot> {
    return this.request("stats", []);
  }

  async incr(key: string, num: number = 1): Promise<number> {
    return this.request("incr", [key, num]);
  }

  async hset(name: string, key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.request("hset", [name, key, value, options]);
  }

  async hget(name: string, key: string): Promise<any> {
    return this.request("hget", [name, key]);
  }

  async hdel(name: string, key: string): Promise<any> {
    return this.request("hdel", [name, key]);
  }

  async zset(name: string, key: string, score: number, options: SetOptions = {}): Promise<any> {
    return this.request("zset", [name, key, score, options]);
  }

  async zget(name: string, key: string): Promise<any> {
    return this.request("zget", [name, key]);
  }

  async zdel(name: string, key: string): Promise<any> {
    return this.request("zdel", [name, key]);
  }

  async multi(): Promise<true> { throw new Error("MULTI is not supported by the remote HTTP transport"); }
  async exec(): Promise<any[]> { throw new Error("EXEC is not supported by the remote HTTP transport"); }
  async discard(): Promise<true> { throw new Error("DISCARD is not supported by the remote HTTP transport"); }
  async watch(_keys: string[]): Promise<true> { throw new Error("WATCH is not supported by the remote HTTP transport"); }
  async unwatch(): Promise<true> { throw new Error("UNWATCH is not supported by the remote HTTP transport"); }
  async publish(_channel: string, _message: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async subscribe(_channel: string, _listener: (message: string) => void): Promise<PubSubSubscription> {
    throw new Error("Pub/Sub subscriptions are not supported by the remote HTTP transport");
  }
  async unsubscribe(_channel?: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async psubscribe(_pattern: string, _listener: (channel: string, message: string) => void): Promise<PubSubSubscription> {
    throw new Error("Pub/Sub subscriptions are not supported by the remote HTTP transport");
  }
  async punsubscribe(_pattern?: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async pubsubChannels(_pattern = "*"): Promise<string[]> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async pubsubNumsub(_channel: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }

  async setnx(key: string, value: any, options: SetOptions = {}): Promise<number> {
    return this.request("setnx", [key, value, options]);
  }

  async getset(key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.request("getset", [key, value, options]);
  }

  async append(key: string, value: string): Promise<number> {
    return this.request("append", [key, value]);
  }

  async strlen(key: string): Promise<number> {
    return this.request("strlen", [key]);
  }

  async unlink(key: string, options?: DelOptions): Promise<number> {
    return this.request("unlink", options === undefined ? [key] : [key, options]);
  }

  async expireat(key: string, timestampMs: number): Promise<boolean> {
    return this.request("expireat", [key, timestampMs]);
  }

  async pexpire(key: string, ttl: number): Promise<boolean> {
    return this.request("pexpire", [key, ttl]);
  }

  async pttl(key: string): Promise<number> {
    return this.request("pttl", [key]);
  }

  async type(key: string): Promise<string> {
    return this.request("type", [key]);
  }

  async rename(key: string, newKey: string): Promise<void> {
    await this.request("rename", [key, newKey]);
  }

  async renamenx(key: string, newKey: string): Promise<boolean> {
    return this.request("renamenx", [key, newKey]);
  }

  async keys(pattern: string = "*"): Promise<string[]> {
    return this.request("keys", [pattern]);
  }

  async randomkey(): Promise<string | undefined> {
    return this.request("randomkey", []);
  }

  async dbsize(): Promise<number> {
    return this.request("dbsize", []);
  }

  async flushall(): Promise<void> {
    await this.request("flushall", []);
  }

  async msetnx(entries: MSetEntry[]): Promise<number> {
    return this.request("msetnx", [entries]);
  }

  async decr(key: string, num: number = 1): Promise<number> {
    return this.request("decr", [key, num]);
  }

  async incrby(key: string, num: number): Promise<number> {
    return this.request("incrby", [key, num]);
  }

  async decrby(key: string, num: number): Promise<number> {
    return this.request("decrby", [key, num]);
  }

  async hgetall(name: string): Promise<Record<string, any>> {
    return this.request("hgetall", [name]);
  }

  async hmget(name: string, fields: string[]): Promise<any[]> {
    return this.request("hmget", [name, fields]);
  }

  async hmset(name: string, values: Record<string, any>, options: SetOptions = {}): Promise<number> {
    return this.request("hmset", [name, values, options]);
  }

  async hexists(name: string, key: string): Promise<boolean> {
    return this.request("hexists", [name, key]);
  }

  async hlen(name: string): Promise<number> {
    return this.request("hlen", [name]);
  }

  async hkeys(name: string): Promise<string[]> {
    return this.request("hkeys", [name]);
  }

  async hvals(name: string): Promise<any[]> {
    return this.request("hvals", [name]);
  }

  async hincrby(name: string, key: string, amount: number): Promise<number> {
    return this.request("hincrby", [name, key, amount]);
  }

  async zrem(name: string, key: string): Promise<number> {
    return this.request("zrem", [name, key]);
  }

  async zrange(name: string, start: number, stop: number): Promise<string[]> {
    return this.request("zrange", [name, start, stop]);
  }

  async zrank(name: string, key: string): Promise<number | undefined> {
    return this.request("zrank", [name, key]);
  }

  async zscore(name: string, key: string): Promise<number | undefined> {
    return this.request("zscore", [name, key]);
  }

  async zcard(name: string): Promise<number> {
    return this.request("zcard", [name]);
  }

  async setbit(key: string, offset: number, value: 0 | 1): Promise<number> { return this.request("setbit", [key, offset, value]); }
  async getbit(key: string, offset: number): Promise<number> { return this.request("getbit", [key, offset]); }
  async bitcount(key: string): Promise<number> { return this.request("bitcount", [key]); }
  async bitop(operation: "AND" | "OR" | "XOR", destination: string, keys: string[]): Promise<number> { return this.request("bitop", [operation, destination, keys]); }
  async bitfield(key: string, operations: Array<{ operation: "GET" | "SET" | "INCRBY"; offset: number; value?: number }>): Promise<Array<number | null>> { return this.request("bitfield", [key, operations]); }
  async pfadd(key: string, values: any[]): Promise<number> { return this.request("pfadd", [key, values]); }
  async pfcount(keys: string[]): Promise<number> { return this.request("pfcount", [keys]); }
  async pfmerge(destination: string, sources: string[]): Promise<number> { return this.request("pfmerge", [destination, sources]); }
  async geoadd(key: string, entries: Array<{ longitude: number; latitude: number; member: string }>): Promise<number> { return this.request("geoadd", [key, entries]); }
  async geodist(key: string, first: string, second: string, unit?: "m" | "km" | "mi"): Promise<number | undefined> { return this.request("geodist", [key, first, second, unit]); }
  async geosearch(key: string, longitude: number, latitude: number, radius: number, unit?: "m" | "km" | "mi"): Promise<string[]> { return this.request("geosearch", [key, longitude, latitude, radius, unit]); }
  async xadd(key: string, fields: Record<string, any>, id?: string): Promise<string> { return this.request("xadd", [key, fields, id]); }
  async xrange(key: string, start?: string, end?: string, count?: number): Promise<Array<{ id: string; fields: Record<string, any> }>> { return this.request("xrange", [key, start, end, count]); }
  async xread(streams: Record<string, string>, count?: number): Promise<Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }>> { return this.request("xread", [streams, count]); }
  async jsonset(key: string, value: any, path?: string): Promise<true> { return this.request("jsonset", [key, value, path]); }
  async jsonget(key: string, path?: string): Promise<any> { return this.request("jsonget", [key, path]); }
  async jsondel(key: string, path?: string): Promise<number> { return this.request("jsondel", [key, path]); }

  async lpush(name: string, values: any[]): Promise<number> {
    return this.request("lpush", [name, values]);
  }

  async rpush(name: string, values: any[]): Promise<number> {
    return this.request("rpush", [name, values]);
  }

  async lpop(name: string): Promise<any> {
    return this.request("lpop", [name]);
  }

  async rpop(name: string): Promise<any> {
    return this.request("rpop", [name]);
  }

  async lrange(name: string, start: number, stop: number): Promise<any[]> {
    return this.request("lrange", [name, start, stop]);
  }

  async llen(name: string): Promise<number> {
    return this.request("llen", [name]);
  }

  async lindex(name: string, index: number): Promise<any> {
    return this.request("lindex", [name, index]);
  }

  async sadd(name: string, values: any[]): Promise<number> {
    return this.request("sadd", [name, values]);
  }

  async srem(name: string, values: any[]): Promise<number> {
    return this.request("srem", [name, values]);
  }

  async smembers(name: string): Promise<any[]> {
    return this.request("smembers", [name]);
  }

  async sismember(name: string, value: any): Promise<boolean> {
    return this.request("sismember", [name, value]);
  }

  async scard(name: string): Promise<number> {
    return this.request("scard", [name]);
  }

  async close(): Promise<void> {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    if (this.dashboardServer) {
      await this.dashboardServer.close();
      this.dashboardServer = undefined;
    }
  }

  async startDashboard(port: number = 8971, tls?: DashboardTlsOptions): Promise<void> {
    if (this.dashboardServer) {
      return;
    }
    this.dashboardServer = await startDashboardServer(this, port, async () => {
      return { username: "admin", passwordHash: "" };
    }, tls);
  }

  async getAllKeys(): Promise<{ key: string; value: any }[]> {
    const list = await this.request("getAllKeys", []);
    return list.map((item: any) => ({ key: item.key, value: item.value }));
  }

  async getAllKeysPage(options: KeyPageOptions = {}): Promise<KeyPageResult> {
    const result = await this.request("getAllKeysPage", [options]);
    return {
      cursor: result.cursor ?? null,
      entries: result.entries.map((entry: any) => ({
        key: entry.key,
        value: entry.value
      }))
    };
  }

  async flush(): Promise<void> {
    return this.request("flush", []);
  }

  async setCredentials(username: string, passwordHash: string): Promise<void> {
    throw new Error("Method not supported on remote client connection");
  }

  async getCredentials(): Promise<{ username: string; passwordHash: string }> {
    throw new Error("Method not supported on remote client connection");
  }

  async startGrpcServer(): Promise<string> {
    throw new Error("Cannot start a gRPC server from a remote connection");
  }
  async startRespServer(_options?: RespServerOptions): Promise<string> {
    throw new Error("Cannot start a RESP server from a remote connection");
  }
}

const REMOVED_ENCRYPTION_MESSAGE =
  "Client-side encryption has been removed from SSDiskDB. Remove encryptionKey and use ssdiskdb:// or ssdiskdb+grpc:// " +
  "connection URIs. Protect data in transit with TLS and data at rest with disk or volume encryption.";

function isConnectionUri(value: string): boolean {
  return /^ssdiskdb(\+grpc)?(\+encry)?:\/\//.test(value);
}

export function parseConnectionString(uri: string): ConnectOptions {
  if (/^ssdiskdb(\+grpc)?\+encry:\/\//.test(uri) || /[?&]key=/.test(uri)) {
    throw new Error(`Failed to parse connection URI: ${REMOVED_ENCRYPTION_MESSAGE}`);
  }
  try {
    const grpcMatch = uri.match(/^ssdiskdb\+grpc:\/\/([^@]+)@([^/]+)\/([^?#]+)$/);
    if (grpcMatch) {
      return {
        grpcTarget: grpcMatch[2],
        apiKey: grpcMatch[1],
        serverId: grpcMatch[3]
      };
    }
    const match = uri.match(/^ssdiskdb:\/\/([^@]+)@([^/]+)\/([^?#]+)$/);
    if (!match) {
      throw new Error("Invalid connection URI format");
    }
    return {
      remoteUrl: `http://${match[2]}`,
      apiKey: match[1],
      serverId: match[3]
    };
  } catch (e: any) {
    throw new Error(`Failed to parse connection URI: ${e.message}`);
  }
}

export async function connect(
  pathOrOptions?: string | ConnectOptions,
  options?: ConnectOptions
): Promise<SSDiskDBClient> {
  for (const supplied of [pathOrOptions, options]) {
    if (supplied && typeof supplied === "object" && (supplied as any).encryptionKey !== undefined) {
      throw new Error(REMOVED_ENCRYPTION_MESSAGE);
    }
  }
  let storagePath = "./ssdb-local-db";
  let startDashboard = false;
  let dashboardPort = 8971;
  let dashboardTls: DashboardTlsOptions | undefined;
  let remoteUrl: string | undefined;
  let grpcTarget: string | undefined;
  let apiKey: string | undefined;
  let serverId = "Local";
  let ttlOptions: TTLOptions | undefined;
  let cacheOptions: CacheOptions | undefined;
  let startRespServer = false;
  let respOptions: RespServerOptions | undefined;
  let limits: DatabaseLimits = {};

  if (typeof pathOrOptions === "string") {
    if (isConnectionUri(pathOrOptions)) {
      const parsed = parseConnectionString(pathOrOptions);
      remoteUrl = parsed.remoteUrl;
      grpcTarget = parsed.grpcTarget;
      apiKey = parsed.apiKey;
      serverId = parsed.serverId || "Local";
    } else {
      storagePath = pathOrOptions;
    }
    if (options) {
      if (options.startDashboard !== undefined) startDashboard = options.startDashboard;
      if (options.dashboardPort !== undefined) dashboardPort = options.dashboardPort;
      if (options.dashboardTls !== undefined) dashboardTls = options.dashboardTls;
      if (options.remoteUrl !== undefined) remoteUrl = options.remoteUrl;
      if (options.grpcTarget !== undefined) grpcTarget = options.grpcTarget;
      if (options.apiKey !== undefined) apiKey = options.apiKey;
      if (options.serverId !== undefined) serverId = options.serverId;
      if (options.ttl !== undefined) ttlOptions = options.ttl;
      if (options.cache !== undefined) cacheOptions = options.cache;
      if (options.limits !== undefined) limits = options.limits;
      if (options.startRespServer !== undefined) startRespServer = options.startRespServer;
      if (options.resp !== undefined) respOptions = options.resp;
    }
  } else if (pathOrOptions && typeof pathOrOptions === "object") {
    let uriParsed: ConnectOptions | undefined;
    if (pathOrOptions.storagePath && isConnectionUri(pathOrOptions.storagePath)) {
      uriParsed = parseConnectionString(pathOrOptions.storagePath);
    }
    
    if (uriParsed) {
      remoteUrl = uriParsed.remoteUrl;
      grpcTarget = uriParsed.grpcTarget;
      apiKey = uriParsed.apiKey;
      serverId = uriParsed.serverId || "Local";
    } else {
      if (pathOrOptions.storagePath) storagePath = pathOrOptions.storagePath;
    }
    if (pathOrOptions.startDashboard !== undefined) startDashboard = pathOrOptions.startDashboard;
    if (pathOrOptions.dashboardPort !== undefined) dashboardPort = pathOrOptions.dashboardPort;
    if (pathOrOptions.dashboardTls !== undefined) dashboardTls = pathOrOptions.dashboardTls;
    if (pathOrOptions.remoteUrl !== undefined) remoteUrl = pathOrOptions.remoteUrl;
    if (pathOrOptions.grpcTarget !== undefined) grpcTarget = pathOrOptions.grpcTarget;
    if (pathOrOptions.apiKey !== undefined) apiKey = pathOrOptions.apiKey;
    if (pathOrOptions.serverId !== undefined) serverId = pathOrOptions.serverId;
    if (pathOrOptions.ttl !== undefined) ttlOptions = pathOrOptions.ttl;
    if (pathOrOptions.cache !== undefined) cacheOptions = pathOrOptions.cache;
    if (pathOrOptions.limits !== undefined) limits = pathOrOptions.limits;
    if (pathOrOptions.startRespServer !== undefined) startRespServer = pathOrOptions.startRespServer;
    if (pathOrOptions.resp !== undefined) respOptions = pathOrOptions.resp;
  }

  if (grpcTarget) {
    if (!apiKey) throw new Error("apiKey is required for gRPC connections");
    const client = new GrpcSSDiskDBClient({
      target: grpcTarget,
      apiKey,
      serverId,
      tls: pathOrOptions && typeof pathOrOptions === "object" ? pathOrOptions.grpcTls : options?.grpcTls,
      requestTimeoutMs: pathOrOptions && typeof pathOrOptions === "object" ? pathOrOptions.requestTimeoutMs : options?.requestTimeoutMs
    });
    await client.handshake();
    if (startDashboard) await client.startDashboard(dashboardPort, dashboardTls);
    return client;
  }

  if (remoteUrl) {
    if (!apiKey) {
      throw new Error("apiKey is required for remote connections");
    }
    const client = new RemoteSSDiskDBClient(remoteUrl, apiKey, serverId);
    await client.handshake();
    if (startDashboard) {
      await client.startDashboard(dashboardPort, dashboardTls);
    }
    return client;
  }

  const { Level: LevelDatabase } = await import("level");
  const levelDb = new LevelDatabase(storagePath);
  await levelDb.open();
  let config: ConfigStore;
  try {
    config = await ConfigStore.open(storagePath);
    await importLegacyLevelConfig(levelDb, config);
    await migrateNamespacePrefixes(levelDb, config);
    await migrateFieldKeys(levelDb, config, storagePath);
  } catch (error) {
    await levelDb.close();
    throw error;
  }
  let client: LocalSSDBClient;
  try {
    client = new LocalSSDBClient(levelDb, ttlOptions, cacheOptions, config, limits);
  } catch (error) {
    config.close();
    await levelDb.close();
    throw error;
  }
  if (pathOrOptions && typeof pathOrOptions === "object" && pathOrOptions.startGrpcServer) {
    await client.startGrpcServer(pathOrOptions.grpc ?? {});
  }
  if (startRespServer) {
    await client.startRespServer(respOptions ?? {});
  }
  if (startDashboard) {
    await client.startDashboard(dashboardPort, dashboardTls);
  }
  return client;
}

export default {
  connect
};
import { Buffer } from "node:buffer";
import { fromWire, toWire } from "./wire-json.ts";
