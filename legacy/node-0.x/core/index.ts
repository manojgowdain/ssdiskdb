import crypto from "node:crypto";
import path from "node:path";
import { Buffer } from "node:buffer";
import { fromWire, toWire } from "./wire-json.ts";
import { isDeepStrictEqual } from "node:util";
import type { Level } from "level";
import { startDashboardServer, DashboardServer, DashboardTlsOptions } from "../dashboard/server.ts";
import type { Listeners } from "../dashboard/connection.ts";

/** The port of a "host:port" or "[v6]:port" address. */
const portOf = (address: string): number => Number(address.slice(address.lastIndexOf(":") + 1));
import { encodeRecord, decodeRecord } from "./codec.ts";
import { jsonPathDelete, jsonPathGet, jsonPathSet, parseJsonPath } from "./json-path.ts";
import { DATA_OPERATIONS } from "./operation-catalog.ts";
import {
  DATA_PREFIXES,
  KIND_TYPE_NAMES,
  escapeKeyName,
  isDerivedKey,
  parseAnyZsetIndexKey,
  parseStorageKey,
  parseZsetIndexKey,
  readableStorageKey,
  serverNamespacePrefix,
  splitNamespace,
  storageKey,
  storagePrefix,
  ttlIndexKey,
  zsetIndexEnd,
  zsetIndexKey,
  zsetIndexNamePrefix,
  zsetIndexPrefix,
  encodeScore
} from "./keys.ts";
import { Metrics, renderPrometheus } from "./metrics.ts";
import { TTLEngine, TTLOptions } from "./ttl.ts";
import { RecordCache, CacheOptions, CacheStats } from "./cache.ts";
import { StatsSnapshot } from "./metrics.ts";
import {
  DEFAULT_MIN_FREE_BYTES,
  Durability,
  ReadOnlyError,
  StorageOptions,
  directorySize,
  levelOpenOptions,
  volumeStats,
  withDurability
} from "./storage.ts";
import {
  BackupHost,
  BackupOptions,
  BackupResult,
  BackupScheduleOptions,
  BackupScheduleStatus,
  BackupScheduler,
  ExportResult,
  ImportOptions,
  ImportResult,
  RawRecord,
  RestoreOptions,
  RestoreResult,
  BackupFormatError,
  createBackup,
  exportData as writeExport,
  importData as readImport,
  restoreBackup
} from "./backup.ts";
import { ConfigStore } from "./config-store.ts";
import { startControlServer, ControlServerHandle } from "./control.ts";
import { analyzeUsage, UsageOptions, UsageReport } from "./usage.ts";
export type { UsageGroup, UsageKey, UsageOptions, UsageReport, ExpiryBuckets } from "./usage.ts";
export type { BackupManager, BackupListItem, BackupOverview, BackupSchedule, BackupPlace } from "./backup-manager.ts";
import { GrpcSSDiskDBClient, GrpcClientOptions, GrpcTlsClientOptions } from "./grpc/client.ts";
import { startGrpcServer as createGrpcServer, GrpcServerHandle, GrpcServerOptions } from "./grpc/server.ts";
import { PubSubBroker, PubSubSubscription } from "./pubsub.ts";
import { BackupManager } from "./backup-manager.ts";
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

/** Options of rateLimit(): `limit` requests per `period` milliseconds, at most `burst` at once. */
export interface RateLimitOptions {
  /** Requests allowed per period (integer, at least 1). */
  limit: number;
  /** The period in milliseconds (integer, at least 1). */
  period: number;
  /** Most requests at once (integer, at least 1). Default: limit. */
  burst?: number;
  /** How many requests this call counts as (integer, at least 0). Default 1; 0 checks without counting. */
  cost?: number;
}

/** Answer of rateLimit(). Times are whole milliseconds. */
export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  /** Requests that would be allowed right now, after this call. */
  remaining: number;
  /** Milliseconds until this call would be allowed: 0 when allowed, -1 when cost is above burst. */
  retryAfter: number;
  /** Milliseconds until the bucket is full again. */
  resetAfter: number;
}

/** rateLimitActivity(): totals since the process started and the most refused keys. */
export interface RateLimitActivityReport {
  checks: number;
  refused: number;
  /** Most refused first; namespace is "Local" or the remote server ID. */
  topRefused: Array<{ namespace: string; key: string; refused: number }>;
}

/** Stored value of a rate-limit key: the theoretical arrival time and the settings last used. */
interface RateLimitRecord {
  tat: number;
  limit: number;
  period: number;
  burst: number;
}

function rateLimitInteger(options: any, name: string, min: number, fallback?: number): number {
  const value = options?.[name] ?? fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`rateLimit ${name} must be an integer of at least ${min}`);
  }
  return value;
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
export interface ScanKeysOptions {
  /** Cursor from the previous call; omit or "0" to start. */
  cursor?: string | null;
  /** Glob pattern (* and ?) the key must match. */
  match?: string;
  /** About how many keys to return per call (default 10). */
  count?: number;
  /** Only keys of this type (string, hash, zset, list, set, stream, json, pf, geo). */
  type?: string;
}
export interface ScanKeysResult {
  /** "0" when the scan is complete. */
  cursor: string;
  keys: string[];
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
  /** `expiresAt` (milliseconds since the epoch) is present only on records that expire. */
  entries: Array<{ key: string; value: any; expiresAt?: number }>;
}

/** A sorted-set member with its score. */
export interface ScoredMember {
  member: string;
  score: number;
}

/**
 * A score bound: a number (inclusive), "-inf"/"+inf", or a string such as
 * "(5" for an exclusive bound, as in Redis ZRANGEBYSCORE.
 */
export type ScoreBound = number | string;

export interface ZRangeOptions {
  /** Return `{ member, score }` objects instead of member names. */
  withScores?: boolean;
}

export interface ZRangeByScoreOptions extends ZRangeOptions {
  /** Skip this many matching members (Redis LIMIT offset). */
  offset?: number;
  /** Return at most this many members (Redis LIMIT count). */
  count?: number;
}

/**
 * A condition checked by atomic(). `field` addresses a hash field; without it
 * `key` is a string key. Exactly one of `exists` and `equals` is given;
 * `equals` compares the decoded value with deep equality.
 */
export type AtomicCheck =
  | { key: string; field?: string; exists: boolean }
  | { key: string; field?: string; equals: any };

/** A write applied by atomic(). Operations apply in order and see each other's effects. */
export type AtomicOperation =
  | { type: "set"; key: string; value: any; ttl?: number; keepTtl?: boolean }
  | { type: "delete"; key: string }
  | { type: "incr"; key: string; by?: number }
  | { type: "hset"; key: string; field: string; value: any; ttl?: number }
  | { type: "hdel"; key: string; field: string }
  | { type: "hincrby"; key: string; field: string; by?: number };

export interface AtomicRequest {
  checks?: AtomicCheck[];
  operations: AtomicOperation[];
}

export interface AtomicResult {
  /** False when a check failed; nothing was written then. */
  ok: boolean;
  /** Index of the first failed check. */
  failedCheck?: number;
  /** One result per operation (as the single-key method would return), when ok. */
  results: any[];
}

export interface HealthReport {
  status: "ok" | "degraded" | "error";
  checks: {
    storage: { ok: boolean; latencyMs?: number; error?: string };
    disk: { ok: boolean; freeBytes?: number; totalBytes?: number; minFreeBytes: number };
    ttl: { ok: boolean };
    writable: { ok: boolean; reason?: string };
  };
}

export interface DatabaseInfo {
  storagePath?: string;
  durability: Durability;
  readOnly: boolean;
  readOnlyReason?: string;
  uptimeMs: number;
  disk: { usageBytes?: number; freeBytes?: number; totalBytes?: number };
  cache: CacheStats;
  stats: StatsSnapshot;
  /** Live logical keys in the local keyspace (only with countKeys). */
  keys?: number;
  leveldb: {
    approximateMemoryUsage?: number;
    filesPerLevel?: number[];
    /** LevelDB's own compaction statistics table. */
    compactionStats?: string;
  };
  backups?: BackupScheduleStatus;
}

export interface IntegrityReport {
  ok: boolean;
  scannedKeys: number;
  records: number;
  recordsByType: Record<string, number>;
  /** Records past their expiry that cleanup has not removed yet (not an error). */
  expiredPending: number;
  /** Records whose payload cannot be decoded (sample of keys). */
  corrupt: string[];
  corruptCount: number;
  /** TTL index rows that point to a missing or re-timed record (harmless; cleanup removes them). */
  staleTtlRows: number;
  /** Records with an expiry but no TTL index row (they expire only when read). */
  missingTtlRows: number;
  /** Sorted-set index rows with no matching member. */
  orphanIndexRows: number;
  /** Sorted-set members missing their index row. */
  missingIndexRows: number;
  unknownKeys: number;
  repaired: number;
  /** Error raised by LevelDB itself while reading (for example a corrupt table file). */
  engineError?: string;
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
  scanKeys(options?: ScanKeysOptions): Promise<ScanKeysResult>;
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
  zrange(name: string, start: number, stop: number, options: ZRangeOptions & { withScores: true }): Promise<ScoredMember[]>;
  zrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<string[] | ScoredMember[]>;
  zrevrange(name: string, start: number, stop: number): Promise<string[]>;
  zrevrange(name: string, start: number, stop: number, options: ZRangeOptions & { withScores: true }): Promise<ScoredMember[]>;
  zrevrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<string[] | ScoredMember[]>;
  zrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<string[]>;
  zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options: ZRangeByScoreOptions & { withScores: true }): Promise<ScoredMember[]>;
  zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options?: ZRangeByScoreOptions): Promise<string[] | ScoredMember[]>;
  zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound): Promise<string[]>;
  zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options: ZRangeByScoreOptions & { withScores: true }): Promise<ScoredMember[]>;
  zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options?: ZRangeByScoreOptions): Promise<string[] | ScoredMember[]>;
  zrank(name: string, key: string): Promise<number | undefined>;
  zrevrank(name: string, key: string): Promise<number | undefined>;
  zscore(name: string, key: string): Promise<number | undefined>;
  zcard(name: string): Promise<number>;
  zcount(name: string, min: ScoreBound, max: ScoreBound): Promise<number>;
  zincrby(name: string, key: string, increment: number): Promise<number>;
  zremrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<number>;

  atomic(request: AtomicRequest): Promise<AtomicResult>;
  cas(key: string, expected: any, value: any, options?: { ttl?: number }): Promise<boolean>;
  /** Counts a request against a token-bucket (GCRA) limit; see RateLimitOptions. */
  rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult>;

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
  /** `host` is the address to listen on (default: every interface). */
  startDashboard(port?: number, tls?: DashboardTlsOptions, host?: string): Promise<void>;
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
  /** Storage-engine settings for a local database: durability, read-only mode, LevelDB tuning. */
  storage?: StorageOptions;
  /** Scheduled backups for a local database. */
  backup?: BackupScheduleOptions;
}

/** Runtime settings of a local database, passed by connect(). */
export interface DatabaseRuntimeOptions {
  storagePath?: string;
  storage?: StorageOptions;
  backup?: BackupScheduleOptions;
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

/** Decodes a record payload: `0x01`+bytes is a Buffer, `0x00`+JSON (or legacy raw JSON) a value. */
function decodePayloadValue(payload: Buffer): any {
  if (payload[0] === 1) return Buffer.from(payload.subarray(1));
  if (payload[0] === 2) throw new LegacyEncryptedValueError();
  const data = payload[0] === 0 ? payload.subarray(1) : payload;
  const raw = data.toString("utf8");
  if (raw.startsWith("gcm:v1:")) throw new LegacyEncryptedValueError();
  if (raw.startsWith("ssdiskdb:bytes:")) return Buffer.from(raw.slice("ssdiskdb:bytes:".length), "base64");
  return deserialize(raw);
}

function encodePayloadValue(value: any): Buffer {
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from([1]), value]);
  return Buffer.concat([Buffer.from([0]), Buffer.from(serialize(value), "utf8")]);
}

const EMPTY = Buffer.alloc(0);

/** The sorted-set index row a member record implies, if any. */
function zsetCompanionKeys(fullKey: string, payload: Buffer): string[] {
  if (!fullKey.startsWith("z:")) return [];
  const parsed = parseStorageKey(fullKey);
  if (!parsed || parsed.field === undefined) return [];
  let score: unknown;
  try {
    score = decodePayloadValue(payload);
  } catch {
    return [];
  }
  return typeof score === "number" && Number.isFinite(score) ? [zsetIndexKey(parsed.name, score, parsed.field)] : [];
}

/** A parsed score bound. */
interface ParsedBound {
  value: number;
  exclusive: boolean;
}

function parseScoreBound(bound: ScoreBound, label: string): ParsedBound {
  if (typeof bound === "number") {
    if (Number.isNaN(bound)) throw new RangeError(`ERR ${label} is not a float`);
    return { value: bound, exclusive: false };
  }
  if (typeof bound !== "string") throw new TypeError(`ERR ${label} is not a float`);
  const exclusive = bound.startsWith("(");
  const text = (exclusive ? bound.slice(1) : bound).trim().toLowerCase();
  const value = text === "-inf" ? -Infinity : text === "+inf" || text === "inf" ? Infinity : Number(text);
  if (text === "" || Number.isNaN(value)) throw new RangeError(`ERR ${label} is not a float`);
  return { value, exclusive };
}

function aboveMin(score: number, min: ParsedBound): boolean {
  return min.exclusive ? score > min.value : score >= min.value;
}

function belowMax(score: number, max: ParsedBound): boolean {
  return max.exclusive ? score < max.value : score <= max.value;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label} must be a non-negative integer`);
  return value;
}

const CATALOG_NAMES = new Set(DATA_OPERATIONS.map((operation) => operation.name));
const innerViews = new WeakMap<object, any>();

/**
 * The view an operation runs against: an object whose prototype is the
 * receiver, with the catalog methods replaced by the unwrapped prototype
 * methods. Nested internal calls (hexists -> hget, cas -> atomic) therefore
 * skip the instrumentation wrapper and are neither timed nor counted twice.
 * Every other property resolves through the prototype chain to the receiver.
 * The view is frozen: an operation that assigned an instance field would
 * throw here instead of silently shadowing it. (AsyncLocalStorage would also
 * work, but enables promise hooks process-wide on Node 20 at ~15% cost.)
 */
function innerView(receiver: object): any {
  let view = innerViews.get(receiver);
  if (!view) {
    const overrides: PropertyDescriptorMap = {};
    for (const name of CATALOG_NAMES) {
      const method = (DatabaseCore.prototype as any)[name];
      if (typeof method === "function") overrides[name] = { value: method, writable: false, enumerable: false };
    }
    view = Object.freeze(Object.create(receiver, overrides));
    innerViews.set(receiver, view);
  }
  return view;
}

export class DatabaseCore implements SSDiskDBClient {
  private db: Level<string, string>;
  private configStore?: ConfigStore;
  private controlServer?: ControlServerHandle;
  private dashboardServer?: DashboardServer;
  private grpcServer?: GrpcServerHandle;
  private respServer?: RespServerHandle;
  /** What start*Server opened, for the dashboard's Connect page. */
  private readonly openListeners: Listeners = {};
  private ttlEngine: TTLEngine;
  private metrics = new Metrics();
  private cache: RecordCache;
  private readonly storagePath?: string;
  private readonly durability: Durability;
  private readonly minFreeBytes: number;
  private readOnlyReason?: string;
  private maintenanceReason?: string;
  private backupScheduler?: BackupScheduler;
  private backupManager?: BackupManager;
  private closed = false;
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
    limits: DatabaseLimits = {},
    runtime: DatabaseRuntimeOptions = {}
  ) {
    const maxBitOffset = limits.maxBitOffset ?? DEFAULT_MAX_BIT_OFFSET;
    if (!Number.isSafeInteger(maxBitOffset) || maxBitOffset < 1 || maxBitOffset > 2 ** 32) {
      throw new RangeError("limits.maxBitOffset must be an integer from 1 to 2^32");
    }
    levelOpenOptions(runtime.storage);
    this.maxBitOffset = maxBitOffset;
    this.storagePath = runtime.storagePath;
    this.durability = runtime.storage?.durability ?? "async";
    this.minFreeBytes = runtime.storage?.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
    if (runtime.storage?.readOnly) this.readOnlyReason = "the database was opened read-only";
    this.db = withDurability(db, this.durability);
    this.configStore = config;
    this.cache = new RecordCache({ enabled: false, ...cacheOptions });
    if (runtime.backup) this.backupScheduler = new BackupScheduler(this.backupHost(), runtime.backup);
    this.ttlEngine = new TTLEngine(this.db, this.metrics, ttlOptions, (key, fn) => this.withKeyLock(key, fn), zsetCompanionKeys);
    this.ttlEngine.start();
    this.instrumentOperations();
    this.backupScheduler?.start();
  }

  /**
   * Wraps every catalog operation once, on the instance:
   *   - writes are rejected in read-only mode or during maintenance;
   *   - between multi() and exec()/discard(), writes are queued and answer
   *     "QUEUED" while reads run at once (calls through direct() see
   *     transactionActive as false and run at once);
   *   - the call is timed into the latency histograms and counted as an
   *     error if it throws. It runs against innerView(this), so nested
   *     internal calls (hexists -> hget) are not measured again.
   */
  private instrumentOperations(): void {
    const metrics = this.metrics;
    for (const operation of DATA_OPERATIONS) {
      const method = (DatabaseCore.prototype as any)[operation.name] as ((...args: any[]) => Promise<any>) | undefined;
      if (typeof method !== "function") continue;
      const { name, readOnly } = operation;
      Object.defineProperty(this, name, {
        configurable: true,
        writable: true,
        value(this: DatabaseCore, ...args: any[]): Promise<any> {
          if (!readOnly) {
            const blocked = this.writeBlockReason();
            if (blocked) {
              metrics.recordOperation(name, readOnly, 0, true);
              return Promise.reject(new ReadOnlyError(blocked));
            }
            if (this.transactionActive) {
              this.transactionQueue.push(() => method.apply(this, args));
              return Promise.resolve("QUEUED");
            }
          }
          const started = performance.now();
          return method.apply(innerView(this), args).then(
            (result: any) => {
              metrics.recordOperation(name, readOnly, performance.now() - started, false);
              return result;
            },
            (error: any) => {
              metrics.recordOperation(name, readOnly, performance.now() - started, true);
              throw error;
            }
          );
        }
      });
    }
  }

  /** Why client writes are rejected right now, or undefined if they are allowed. */
  private writeBlockReason(): string | undefined {
    return this.maintenanceReason ?? this.readOnlyReason;
  }

  private assertWritable(): void {
    const reason = this.writeBlockReason();
    if (reason) throw new ReadOnlyError(reason);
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
      for (const companion of zsetCompanionKeys(fullKey, record.payload)) batch.del(companion);
      await batch.write();
      this.cache.invalidate(fullKey);
      this.metrics.recordExpired();
      return undefined;
    }
    return record;
  }

  /**
   * Writes a record; call inside the key's lock. `previousExpiresAt` lets the
   * old TTL index row be removed in the same batch. Sorted-set members also
   * replace their score index row, so this reads the previous record for them.
   */
  private async writeRecord(fullKey: string, payload: Buffer, expiresAt?: number, previousExpiresAt?: number): Promise<void> {
    const encoded = encodeRecord(payload, expiresAt);
    const indexed = fullKey.startsWith("z:");
    let previousCompanions: string[] = [];
    if (indexed) {
      const previous = await this.readRecord(fullKey);
      if (previous) {
        previousCompanions = zsetCompanionKeys(fullKey, previous.payload);
        previousExpiresAt ??= previous.expiresAt;
      }
    }
    if (!indexed && expiresAt === undefined && previousExpiresAt === undefined) {
      await this.db.put(fullKey, encoded, { valueEncoding: "buffer" } as any);
    } else {
      const batch = this.db.batch();
      if (previousExpiresAt !== undefined) batch.del(ttlIndexKey(previousExpiresAt, fullKey));
      for (const companion of previousCompanions) batch.del(companion);
      batch.put(fullKey, encoded, { valueEncoding: "buffer" } as any);
      if (expiresAt !== undefined) batch.put(ttlIndexKey(expiresAt, fullKey), "", { valueEncoding: "utf8" } as any);
      for (const companion of zsetCompanionKeys(fullKey, payload)) {
        batch.put(companion, encodeRecord(EMPTY, expiresAt), { valueEncoding: "buffer" } as any);
      }
      await batch.write();
    }
    this.cache.invalidate(fullKey);
    this.metrics.recordWrite(encoded.length);
    if (this.writeWaiters.size > 0) this.notifyWrite(fullKey);
  }

  // --- primitives for the Redis listener (see resp/protocol.ts RespEngine) ---

  private writeWaiters = new Map<string, Set<() => void>>();

  private notifyWrite(fullKey: string): void {
    const name = fullKey.startsWith("z:") ? `z:${parseStorageKey(fullKey)?.name}` : fullKey;
    for (const wake of this.writeWaiters.get(name) ?? []) wake();
  }

  /** Settles at the next write to one of the keys, after `timeoutMs`, or when `signal` aborts. */
  nextWrite(kind: "l" | "z" | "x", names: string[], timeoutMs: number, signal: AbortSignal): { done: Promise<void>; cancel(): void } {
    const watched = names.map((name) => `${kind}:${name}`);
    let cancel!: () => void;
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(() => cancel(), Math.max(0, timeoutMs));
      cancel = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        for (const name of watched) {
          const waiters = this.writeWaiters.get(name);
          waiters?.delete(cancel);
          if (waiters?.size === 0) this.writeWaiters.delete(name);
        }
        resolve();
      };
      for (const name of watched) {
        const waiters = this.writeWaiters.get(name) ?? new Set();
        this.writeWaiters.set(name, waiters.add(cancel));
      }
      signal.addEventListener("abort", cancel);
    });
    return { done, cancel };
  }

  /**
   * Reads and replaces a one-record value under its lock, keeping its expiry.
   * `edit` gets a fresh copy; an empty or undefined new value deletes the key.
   */
  async editCollection<T>(kind: "s" | "l" | "st" | "x" | "geo", name: string, edit: (current: any) => { value?: any; keep?: boolean; result: T }): Promise<T> {
    this.assertWritable();
    const fullKey = `${kind}:${name}`;
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : undefined;
      if (kind !== "s" && current !== undefined && !Array.isArray(current)) throw new TypeError("WRONGTYPE Operation against a key holding the wrong kind of value");
      const { value, keep, result } = edit(current);
      if (keep) return result;
      if (value === undefined || (kind !== "s" && value.length === 0)) {
        if (record) await this.removeLiveRecord(fullKey);
      } else {
        await this.writeRecord(fullKey, this.encodePayload(value), record?.expiresAt, record?.expiresAt);
      }
      return result;
    });
  }

  async readCollection(kind: "l" | "st" | "x" | "geo", name: string): Promise<any[]> {
    const record = await this.readLiveRecord(`${kind}:${name}`);
    const value = record ? this.decodePayload(record.payload) : [];
    if (!Array.isArray(value)) throw new TypeError("WRONGTYPE Operation against a key holding the wrong kind of value");
    return value;
  }

  /**
   * The expiry every field of a hash or sorted set has in common, which is how
   * EXPIRE on the whole key looks. Undefined if any field differs by a second
   * or more: a field given the shared expiry as a TTL can land some
   * milliseconds after the others. Reads at most 64 fields.
   */
  async sharedExpiry(kind: "h" | "z", name: string): Promise<number | undefined> {
    const prefix = storageKey(kind, name);
    const now = Date.now();
    let shared: number | undefined;
    for await (const [, raw] of this.db.iterator({ gte: prefix, lte: `${prefix}\uffff`, limit: 64, valueEncoding: "buffer" } as any)) {
      const { expiresAt } = decodeRecord(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw)));
      if (expiresAt !== undefined && expiresAt <= now) continue;
      if (expiresAt === undefined || (shared !== undefined && Math.abs(shared - expiresAt) >= 1000)) return undefined;
      shared = Math.min(shared ?? expiresAt, expiresAt);
    }
    return shared;
  }

  /** Changes whenever the key's value or expiry does; what WATCH compares. */
  async fingerprint(name: string): Promise<string> {
    const hash = crypto.createHash("sha1");
    const now = Date.now();
    const fullKeys = await this.storageKeysOf(name);
    const records = await this.readRecords(fullKeys);
    records.forEach((record, index) => {
      if (!record || (record.expiresAt !== undefined && record.expiresAt <= now)) return;
      hash.update(`${fullKeys[index].length}:${fullKeys[index]}:${record.expiresAt ?? ""}:${record.payload.length}:`).update(record.payload);
    });
    return hash.digest("hex");
  }

  /** Copies a key, every type of it, with its expiry, replacing `destination`. */
  async copyKey(source: string, destination: string): Promise<boolean> {
    this.assertWritable();
    const sources = await this.storageKeysOf(source);
    const target = (fullKey: string) => {
      const parsed = parseStorageKey(fullKey)!;
      return storageKey(parsed.kind, destination, parsed.field);
    };
    const old = await this.storageKeysOf(destination);
    return this.withKeyLocks([...sources, ...old, ...sources.map(target)], async () => {
      const live: Array<[string, { payload: Buffer; expiresAt?: number }]> = [];
      for (const fullKey of sources) {
        const record = await this.readLiveRecord(fullKey);
        if (record) live.push([target(fullKey), record]);
      }
      if (live.length === 0) return false;
      for (const fullKey of old) await this.removeLiveRecord(fullKey);
      for (const [fullKey, record] of live) await this.writeRecord(fullKey, record.payload, record.expiresAt);
      return true;
    });
  }

  /** Deletes a record, its TTL index entry and index rows; call inside the key's lock. 1 if a live record was removed. */
  private async removeLiveRecord(fullKey: string): Promise<number> {
    const record = await this.readLiveRecord(fullKey);
    if (!record) return 0;
    const batch = this.db.batch();
    batch.del(fullKey);
    if (record.expiresAt !== undefined) batch.del(ttlIndexKey(record.expiresAt, fullKey));
    for (const companion of zsetCompanionKeys(fullKey, record.payload)) batch.del(companion);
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
    const blocked = this.writeBlockReason();
    if (blocked && this.transactionQueue.length > 0) {
      this.transactionActive = false;
      this.transactionQueue = [];
      this.transactionWatching.clear();
      throw new ReadOnlyError(blocked);
    }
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
    if (!this.grpcServer) {
      this.grpcServer = await createGrpcServer(this, options);
      this.openListeners.grpc = { port: portOf(this.grpcServer.address), tls: Boolean(options.privateKey) };
    }
    return this.grpcServer.address;
  }

  async startRespServer(options: RespServerOptions = {}): Promise<string> {
    if (!this.respServer) {
      this.respServer = await createRespServer(this, options);
      this.openListeners.resp = {
        port: portOf(this.respServer.address),
        host: options.host ?? "127.0.0.1",
        tls: Boolean(options.tls),
        password: Boolean(options.password)
      };
    }
    return this.respServer.address;
  }

  /** The listeners this process opened: dashboard and HTTP API, gRPC, and the Redis port. */
  listeners(): Listeners {
    return JSON.parse(JSON.stringify(this.openListeners));
  }

  private validateTtl(ttl: number): number {
    if (!Number.isFinite(ttl) || ttl < 0) throw new RangeError("TTL must be a finite non-negative number of milliseconds");
    const expiresAt = Date.now() + ttl;
    if (!Number.isSafeInteger(Math.floor(expiresAt))) throw new RangeError("TTL exceeds the supported timestamp range");
    return Math.floor(expiresAt);
  }

  private decodePayload(payload: Buffer): any {
    return decodePayloadValue(payload);
  }

  private encodePayload(value: any): Buffer {
    return encodePayloadValue(value);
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
    // The key lock also coalesces concurrent misses (stampede protection):
    // the first caller loads the record, the others then hit the cache.
    return this.withKeyLock(fullKey, async () => {
      const cached = this.cache.get(fullKey);
      if (cached) {
        this.metrics.recordCacheHit();
        return cached.negative ? undefined : this.decodePayload(Buffer.from(cached.value));
      }
      this.metrics.recordCacheMiss();
      const record = await this.readLiveRecord(fullKey);
      if (!record) {
        this.cache.setNegative(fullKey);
        return undefined;
      }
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
        for (const companion of zsetCompanionKeys(fullKey, record.payload)) batch.del(companion);
      }
      for (const [fullKey, record] of live) {
        const moved = target(fullKey);
        const encoded = encodeRecord(record.payload, record.expiresAt);
        batch.del(fullKey);
        if (record.expiresAt !== undefined) batch.del(ttlIndexKey(record.expiresAt, fullKey));
        for (const companion of zsetCompanionKeys(fullKey, record.payload)) batch.del(companion);
        batch.put(moved, encoded as any, { valueEncoding: "buffer" } as any);
        if (record.expiresAt !== undefined) batch.put(ttlIndexKey(record.expiresAt, moved), "", { valueEncoding: "utf8" } as any);
        for (const companion of zsetCompanionKeys(moved, record.payload)) {
          batch.put(companion, encodeRecord(EMPTY, record.expiresAt), { valueEncoding: "buffer" } as any);
        }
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
   * Cursor-based key listing (like Redis SCAN): about `count` logical keys
   * per call, in storage order, without loading the keyspace into memory.
   * Pass the returned cursor back until it is "0". A key that exists as two
   * types is returned once per type; keys created during a scan may or may
   * not be returned. Remote namespaces are not listed.
   */
  async scanKeys(options: ScanKeysOptions = {}): Promise<ScanKeysResult> {
    const result = await this.scanKeysUnder("", options);
    return { cursor: result.cursor, keys: result.keys.filter((key) => splitNamespace(key).server === "Local") };
  }

  /** scanKeys() over names starting with `namePrefix`, returned without it. */
  async scanKeysUnder(namePrefix: string, options: ScanKeysOptions = {}): Promise<ScanKeysResult> {
    const count = options.count === undefined ? 10 : options.count;
    if (!Number.isSafeInteger(count) || count < 1 || count > 10_000) throw new RangeError("SCAN count must be an integer from 1 to 10000");
    const kinds = options.type === undefined ? DATA_PREFIXES : this.kindsOfType(options.type);
    const matcher = options.match === undefined ? undefined : this.globToRegExp(String(options.match));
    let startKind = 0;
    let after: string | undefined;
    if (options.cursor !== undefined && options.cursor !== null && options.cursor !== "0") {
      const match = /^(\d+):(.*)$/.exec(String(options.cursor));
      if (!match || Number(match[1]) >= kinds.length) throw new RangeError("ERR invalid cursor");
      startKind = Number(match[1]);
      after = Buffer.from(match[2], "base64url").toString("utf8");
    }
    const keys: string[] = [];
    const now = Date.now();
    let examined = 0;
    for (let k = startKind; k < kinds.length; k++) {
      const kind = kinds[k];
      const fielded = kind === "h" || kind === "z";
      const base = storagePrefix(kind, namePrefix);
      const resume = k === startKind && after !== undefined
        ? { gt: fielded ? `${kind}:${escapeKeyName(namePrefix + after)};` : `${kind}:${namePrefix}${after}` }
        : { gte: base };
      const iterator = this.db.iterator({ ...resume, lte: `${base}\uffff`, valueEncoding: "buffer" } as any);
      try {
        for (;;) {
          const entry = await iterator.next();
          if (entry === undefined) break;
          const [rawKey, rawValue] = entry as unknown as [string, Buffer];
          examined++;
          const parsed = parseStorageKey(String(rawKey));
          if (!parsed || !parsed.name.startsWith(namePrefix)) continue;
          const { expiresAt } = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
          if (expiresAt !== undefined && expiresAt <= now) continue;
          const name = parsed.name.slice(namePrefix.length);
          // A hash or sorted set is one key: skip its remaining fields.
          if (fielded) (iterator as any).seek(`${kind}:${escapeKeyName(parsed.name)};`);
          if (!matcher || matcher.test(name)) keys.push(name);
          if (keys.length >= count || examined >= count * 100) {
            return { cursor: `${k}:${Buffer.from(name, "utf8").toString("base64url")}`, keys };
          }
        }
      } finally {
        await iterator.close();
      }
    }
    return { cursor: "0", keys };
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

  async rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    const limit = rateLimitInteger(options, "limit", 1);
    const period = rateLimitInteger(options, "period", 1);
    const burst = rateLimitInteger(options, "burst", 1, limit);
    const cost = rateLimitInteger(options, "cost", 0, 1);
    const fullKey = this.getFullKey("rl", key);
    const result = await this.withKeyLock(fullKey, async (): Promise<RateLimitResult> => {
      // GCRA: tat is the time the bucket would be full again; each request moves it on by one emission interval.
      // Integer arithmetic in units of 1/limit ms, where the emission interval is exactly `period` units:
      // period / limit in floating point, added to an epoch-ms time, refused the last request of a full burst.
      const now = Date.now();
      const units = BigInt(limit);
      const nowUnits = BigInt(now) * units;
      const emission = BigInt(period);
      const tolerance = emission * BigInt(burst);
      const record = await this.readLiveRecord(fullKey);
      const stored = record ? (this.decodePayload(record.payload) as Partial<RateLimitRecord>) : undefined;
      const storedUnits = typeof stored?.tat === "number" && Number.isFinite(stored.tat) ? BigInt(Math.round(stored.tat * limit)) : nowUnits;
      const tat = storedUnits > nowUnits ? storedUnits : nowUnits;
      /** Whole milliseconds from a span of units: rounded up, since waiting less than this is too early. */
      const ms = (span: bigint): number => (span <= 0n ? 0 : Number((span + units - 1n) / units));
      const answer = (allowed: boolean, resultTat: bigint, retryAfter: number): RateLimitResult => {
        const left = tolerance - (resultTat - nowUnits);
        return { allowed, limit, remaining: left <= 0n ? 0 : Math.min(burst, Number(left / emission)), retryAfter, resetAfter: ms(resultTat - nowUnits) };
      };
      if (cost > burst) return answer(false, tat, -1);
      const newTat = tat + emission * BigInt(cost);
      const allowAt = newTat - tolerance;
      if (nowUnits < allowAt) return answer(false, tat, ms(allowAt - nowUnits));
      const result = answer(true, newTat, 0);
      if (cost > 0) {
        const value: RateLimitRecord = { tat: Number(newTat) / limit, limit, period, burst };
        await this.writeRecord(fullKey, this.encodePayload(value), now + Math.max(1, result.resetAfter));
      }
      return result;
    });
    this.metrics.rateLimits.record(key, result.allowed);
    return result;
  }

  /**
   * rateLimit() activity since the process started, with the most refused keys.
   * Local only (not an operation): key names must not reach other namespaces.
   */
  rateLimitActivity(top = 10): RateLimitActivityReport {
    const activity = this.metrics.rateLimits;
    return {
      checks: activity.checks,
      refused: activity.refused,
      topRefused: activity.top(top).map(({ key, refused }) => {
        const { server, key: name } = splitNamespace(key);
        return { namespace: server, key: name, refused };
      })
    };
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
      const field = fullKey.substring(prefix.length);
      const value = this.decodePayload(record.payload);
      // Plain assignment of "__proto__" would set the object's prototype instead of a field.
      if (field === "__proto__") Object.defineProperty(result, field, { value, enumerable: true, configurable: true, writable: true });
      else result[field] = value;
    }
    return result;
  }

  /** Values of several fields in one storage read; undefined for missing fields. */
  async hmget(name: string, fields: string[]): Promise<any[]> {
    if (!Array.isArray(fields)) throw new TypeError("HMGET fields must be an array");
    const records = await this.readRecords(fields.map((field) => this.getFullKey("h", name, String(field))));
    const now = Date.now();
    return records.map((record) => {
      if (!record || (record.expiresAt !== undefined && record.expiresAt <= now)) return undefined;
      this.metrics.recordRead(record.payload.length);
      return this.decodePayload(record.payload);
    });
  }

  /** Writes several fields in one atomic batch. `options.ttl` applies to each written field. */
  async hmset(name: string, values: Record<string, any>, options: SetOptions = {}): Promise<number> {
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new TypeError("HMSET values must be an object of field: value");
    const expiresAt = options.ttl === undefined ? undefined : this.validateTtl(options.ttl);
    const records = Object.entries(values).map(([field, value]) => ({
      key: this.getFullKey("h", name, field),
      payload: this.encodePayload(value),
      expiresAt
    }));
    if (records.length === 0) return 0;
    return this.withKeyLocks(records.map((record) => record.key), () => this.commitRecords(records, []));
  }

  async hexists(name: string, key: string): Promise<boolean> {
    return this.hasLiveRecord(this.getFullKey("h", name, key));
  }

  /** Live field names, without decoding values. */
  private async hashFields(name: string): Promise<string[]> {
    const prefix = storageKey("h", name);
    const now = Date.now();
    const fields: string[] = [];
    for await (const [rawKey, rawValue] of this.db.iterator({ gte: prefix, lte: `${prefix}￿`, valueEncoding: "buffer" } as any)) {
      const { expiresAt } = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (expiresAt !== undefined && expiresAt <= now) continue;
      fields.push(String(rawKey).substring(prefix.length));
    }
    return fields;
  }

  async hlen(name: string): Promise<number> {
    return (await this.hashFields(name)).length;
  }

  async hkeys(name: string): Promise<string[]> {
    return this.hashFields(name);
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
      return this.decodePayload(record.payload);
    });
  }

  /** Deletes one sorted-set member: 1 if it existed, otherwise 0. */
  async zdel(name: string, key: string): Promise<any> {
    const fullKey = this.getFullKey("z", name, key);
    return this.withKeyLock(fullKey, () => this.removeLiveRecord(fullKey));
  }

  /** Removes one member (and its TTL and index rows): 1 if it existed, otherwise 0. */
  async zrem(name: string, key: string): Promise<number> {
    const fullKey = this.getFullKey("z", name, key);
    return this.withKeyLock(fullKey, () => this.removeLiveRecord(fullKey));
  }

  /**
   * Walks the score index of `name` in score order (reverse: descending),
   * skipping expired members and stopping at the score bounds. Only the part
   * of the set inside the bounds is read from LevelDB.
   */
  private async *zscan(name: string, options: { reverse?: boolean; min?: ParsedBound; max?: ParsedBound } = {}): AsyncGenerator<ScoredMember> {
    const prefix = zsetIndexPrefix(name);
    const range: Record<string, string> = { gte: prefix, lt: zsetIndexEnd(name) };
    if (options.min && options.min.value !== -Infinity) range.gte = `${prefix}${encodeScore(options.min.value)}`;
    if (options.max && options.max.value !== Infinity) range.lt = `${prefix}${encodeScore(options.max.value)};`;
    const now = Date.now();
    for await (const [rawKey, rawValue] of this.db.iterator({ ...range, reverse: Boolean(options.reverse), valueEncoding: "buffer" } as any)) {
      const parsed = parseZsetIndexKey(String(rawKey), prefix);
      if (!parsed) continue;
      const { expiresAt } = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (expiresAt !== undefined && expiresAt <= now) continue;
      if (options.min && !aboveMin(parsed.score, options.min)) {
        if (options.reverse) return;
        continue;
      }
      if (options.max && !belowMax(parsed.score, options.max)) {
        if (!options.reverse) return;
        continue;
      }
      yield parsed;
    }
  }

  /** Live index rows in a raw key range. */
  private async countIndexRows(range: Record<string, string>): Promise<number> {
    const now = Date.now();
    let count = 0;
    for await (const rawValue of this.db.values({ ...range, valueEncoding: "buffer" } as any)) {
      const { expiresAt } = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
      if (expiresAt === undefined || expiresAt > now) count++;
    }
    return count;
  }

  private async zrangeByRank(name: string, start: number, stop: number, options: ZRangeOptions, reverse: boolean): Promise<any[]> {
    if (!Number.isInteger(start) || !Number.isInteger(stop)) throw new RangeError(`${reverse ? "ZREVRANGE" : "ZRANGE"} offsets must be integers`);
    let from = start;
    let to = stop;
    if (start < 0 || stop < 0) {
      const card = await this.zcard(name);
      from = start < 0 ? Math.max(card + start, 0) : start;
      to = stop < 0 ? card + stop : stop;
    }
    if (to < 0 || to < from) return [];
    const result: any[] = [];
    let index = 0;
    for await (const entry of this.zscan(name, { reverse })) {
      if (index > to) break;
      if (index >= from) result.push(options?.withScores ? entry : entry.member);
      index++;
    }
    return result;
  }

  /** Members by rank, lowest score first (negative indexes count from the end, as in Redis). */
  async zrange(name: string, start: number, stop: number): Promise<string[]>;
  async zrange(name: string, start: number, stop: number, options: ZRangeOptions & { withScores: true }): Promise<ScoredMember[]>;
  async zrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<string[] | ScoredMember[]>;
  async zrange(name: string, start: number, stop: number, options: ZRangeOptions = {}): Promise<any[]> {
    return this.zrangeByRank(name, start, stop, options, false);
  }

  /** Members by rank, highest score first. */
  async zrevrange(name: string, start: number, stop: number): Promise<string[]>;
  async zrevrange(name: string, start: number, stop: number, options: ZRangeOptions & { withScores: true }): Promise<ScoredMember[]>;
  async zrevrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<string[] | ScoredMember[]>;
  async zrevrange(name: string, start: number, stop: number, options: ZRangeOptions = {}): Promise<any[]> {
    return this.zrangeByRank(name, start, stop, options, true);
  }

  private async zrangeByScoreBounds(name: string, low: ScoreBound, high: ScoreBound, options: ZRangeByScoreOptions, reverse: boolean): Promise<any[]> {
    const min = parseScoreBound(low, "min");
    const max = parseScoreBound(high, "max");
    const offset = options?.offset === undefined ? 0 : nonNegativeInteger(options.offset, "offset");
    const count = options?.count === undefined || options.count < 0 ? Infinity : nonNegativeInteger(options.count, "count");
    const result: any[] = [];
    if (count === 0) return result;
    let skipped = 0;
    for await (const entry of this.zscan(name, { reverse, min, max })) {
      if (skipped < offset) {
        skipped++;
        continue;
      }
      result.push(options?.withScores ? entry : entry.member);
      if (result.length >= count) break;
    }
    return result;
  }

  /** Members with min <= score <= max, lowest first. Bounds may be "-inf", "+inf" or "(n" (exclusive). */
  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<string[]>;
  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options: ZRangeByScoreOptions & { withScores: true }): Promise<ScoredMember[]>;
  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options?: ZRangeByScoreOptions): Promise<string[] | ScoredMember[]>;
  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options: ZRangeByScoreOptions = {}): Promise<any[]> {
    return this.zrangeByScoreBounds(name, min, max, options, false);
  }

  /** Members with max >= score >= min, highest first (note the argument order, as in Redis). */
  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound): Promise<string[]>;
  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options: ZRangeByScoreOptions & { withScores: true }): Promise<ScoredMember[]>;
  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options?: ZRangeByScoreOptions): Promise<string[] | ScoredMember[]>;
  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options: ZRangeByScoreOptions = {}): Promise<any[]> {
    return this.zrangeByScoreBounds(name, min, max, options, true);
  }

  /** 0-based rank by ascending score; undefined if the member does not exist. */
  async zrank(name: string, key: string): Promise<number | undefined> {
    const score = await this.zscore(name, key);
    if (score === undefined) return undefined;
    return this.countIndexRows({ gte: zsetIndexPrefix(name), lt: zsetIndexKey(name, score, key) });
  }

  /** 0-based rank by descending score; undefined if the member does not exist. */
  async zrevrank(name: string, key: string): Promise<number | undefined> {
    const score = await this.zscore(name, key);
    if (score === undefined) return undefined;
    return this.countIndexRows({ gt: zsetIndexKey(name, score, key), lt: zsetIndexEnd(name) });
  }

  async zscore(name: string, key: string): Promise<number | undefined> {
    const value = await this.zget(name, key);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }

  async zcard(name: string): Promise<number> {
    return this.countIndexRows({ gte: zsetIndexPrefix(name), lt: zsetIndexEnd(name) });
  }

  /** Members with a score inside the bounds. */
  async zcount(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    let count = 0;
    for await (const _entry of this.zscan(name, { min: parseScoreBound(min, "min"), max: parseScoreBound(max, "max") })) count++;
    return count;
  }

  /** Adds `increment` to a member's score (a missing member starts at 0) and returns the new score. */
  async zincrby(name: string, key: string, increment: number): Promise<number> {
    if (typeof increment !== "number" || !Number.isFinite(increment)) throw new TypeError("ERR value is not a valid float");
    const fullKey = this.getFullKey("z", name, key);
    return this.withKeyLock(fullKey, async () => {
      const record = await this.readLiveRecord(fullKey);
      const current = record ? this.decodePayload(record.payload) : 0;
      if (typeof current !== "number" || !Number.isFinite(current)) throw new TypeError("ERR hash value is not a float");
      const next = current + increment;
      if (!Number.isFinite(next)) throw new RangeError("ERR resulting score is not a finite number");
      await this.writeRecord(fullKey, this.encodePayload(next), record?.expiresAt);
      return next;
    });
  }

  /** Removes every member whose score is inside the bounds, in one batch; returns how many. */
  async zremrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    const low = parseScoreBound(min, "min");
    const high = parseScoreBound(max, "max");
    const members: string[] = [];
    for await (const entry of this.zscan(name, { min: low, max: high })) members.push(entry.member);
    if (members.length === 0) return 0;
    const fullKeys = members.map((member) => this.getFullKey("z", name, member));
    return this.withKeyLocks(fullKeys, async () => {
      // Re-check under the locks: a member may have moved since the scan.
      const records = await this.readRecords(fullKeys);
      const now = Date.now();
      const batch = this.db.batch();
      let removed = 0;
      records.forEach((record, index) => {
        if (!record || (record.expiresAt !== undefined && record.expiresAt <= now)) return;
        const score = this.decodePayload(record.payload);
        if (typeof score !== "number" || !aboveMin(score, low) || !belowMax(score, high)) return;
        const fullKey = fullKeys[index];
        batch.del(fullKey);
        if (record.expiresAt !== undefined) batch.del(ttlIndexKey(record.expiresAt, fullKey));
        for (const companion of zsetCompanionKeys(fullKey, record.payload)) batch.del(companion);
        removed++;
      });
      await batch.write();
      for (const fullKey of fullKeys) this.cache.invalidate(fullKey);
      this.metrics.deletes += removed;
      return removed;
    });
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

  /**
   * Applies `operations` only if every check holds, as ONE LevelDB write
   * batch: either all of them are stored or none is.
   *
   * Guarantees: every involved key (checked or written) is locked for the
   * whole call, so no other SSDiskDB operation in this process can change
   * them between the checks and the commit. Operations apply in order to an
   * in-memory view, so later operations see earlier ones (set then incr).
   * Any error (a failed check, a non-integer incr, a bad TTL) leaves the
   * database untouched. Durability follows storage.durability. Reads of keys
   * that are not part of the request are not isolated.
   *
   * Keys are string keys; with `field`, hash fields.
   */
  async atomic(request: AtomicRequest): Promise<AtomicResult> {
    if (!request || typeof request !== "object" || !Array.isArray(request.operations)) {
      throw new TypeError("atomic() takes { checks?: [...], operations: [...] }");
    }
    const checks = request.checks ?? [];
    if (!Array.isArray(checks)) throw new TypeError("atomic() checks must be an array");
    if (checks.length + request.operations.length > 10_000) throw new RangeError("atomic() accepts at most 10000 checks and operations together");
    const address = (key: unknown, field: unknown, label: string): string => {
      if (typeof key !== "string") throw new TypeError(`${label}: key must be a string`);
      if (field === undefined) return this.getFullKey("s", key);
      if (typeof field !== "string") throw new TypeError(`${label}: field must be a string`);
      return this.getFullKey("h", key, field);
    };
    const checkKeys = checks.map((check, index) => {
      const label = `checks[${index}]`;
      if (!check || typeof check !== "object") throw new TypeError(`${label} must be an object`);
      const hasExists = "exists" in check;
      if (hasExists === ("equals" in check)) throw new TypeError(`${label} needs exactly one of exists or equals`);
      if (hasExists && typeof (check as any).exists !== "boolean") throw new TypeError(`${label}.exists must be a boolean`);
      return address(check.key, check.field, label);
    });
    const plans = request.operations.map((operation, index) => {
      const label = `operations[${index}]`;
      if (!operation || typeof operation !== "object") throw new TypeError(`${label} must be an object`);
      const ttl = (operation as any).ttl;
      const expiresAt = ttl === undefined ? undefined : this.validateTtl(ttl);
      switch (operation.type) {
        case "set":
          if (operation.keepTtl && ttl !== undefined) throw new TypeError(`${label}: keepTtl and ttl cannot be combined`);
          return { operation, fullKey: address(operation.key, undefined, label), expiresAt, by: 0 };
        case "delete":
          return { operation, fullKey: address(operation.key, undefined, label), expiresAt, by: 0 };
        case "incr":
          return { operation, fullKey: address(operation.key, undefined, label), expiresAt, by: assertSafeInteger(operation.by ?? 1) };
        case "hset":
        case "hdel":
          return { operation, fullKey: address(operation.key, operation.field, label), expiresAt, by: 0 };
        case "hincrby":
          return { operation, fullKey: address(operation.key, operation.field, label), expiresAt, by: assertSafeInteger(operation.by ?? 1) };
        default:
          throw new TypeError(`${label}: unknown type ${JSON.stringify((operation as any).type)}; expected set, delete, incr, hset, hdel or hincrby`);
      }
    });
    const fullKeys = [...new Set([...checkKeys, ...plans.map((plan) => plan.fullKey)])];
    return this.withKeyLocks(fullKeys, async () => {
      const stored = await this.readRecords(fullKeys);
      const now = Date.now();
      interface View { payload?: Buffer; expiresAt?: number; original?: { payload: Buffer; expiresAt?: number }; dirty: boolean }
      const views = new Map<string, View>();
      fullKeys.forEach((fullKey, index) => {
        const record = stored[index];
        const live = record !== undefined && (record.expiresAt === undefined || record.expiresAt > now);
        views.set(fullKey, { payload: live ? record!.payload : undefined, expiresAt: live ? record!.expiresAt : undefined, original: record, dirty: false });
      });
      for (let index = 0; index < checks.length; index++) {
        const check = checks[index] as any;
        const view = views.get(checkKeys[index])!;
        const holds = "exists" in check
          ? (view.payload !== undefined) === check.exists
          : view.payload !== undefined && isDeepStrictEqual(this.decodePayload(view.payload), check.equals);
        if (!holds) return { ok: false, failedCheck: index, results: [] };
      }
      const results: any[] = [];
      for (const plan of plans) {
        const view = views.get(plan.fullKey)!;
        const operation = plan.operation;
        if (operation.type === "set" || operation.type === "hset") {
          view.expiresAt = operation.type === "set" && operation.keepTtl ? view.expiresAt : plan.expiresAt;
          view.payload = this.encodePayload(operation.value);
          results.push(1);
        } else if (operation.type === "delete" || operation.type === "hdel") {
          results.push(view.payload === undefined ? 0 : 1);
          view.payload = undefined;
          view.expiresAt = undefined;
        } else {
          const current = view.payload === undefined ? 0 : storedInteger(this.decodePayload(view.payload));
          const next = current + plan.by;
          if (!Number.isSafeInteger(next)) throw new RangeError("ERR increment or decrement would overflow");
          view.payload = this.encodePayload(next);
          results.push(next);
        }
        view.dirty = true;
      }
      const batch = this.db.batch();
      let bytes = 0;
      let writes = 0;
      let deletes = 0;
      for (const [fullKey, view] of views) {
        if (!view.dirty) continue;
        const previousExpiry = view.original?.expiresAt;
        if (previousExpiry !== undefined && (view.payload === undefined || previousExpiry !== view.expiresAt)) {
          batch.del(ttlIndexKey(previousExpiry, fullKey));
        }
        if (view.payload === undefined) {
          if (view.original) {
            batch.del(fullKey);
            deletes++;
          }
          continue;
        }
        const encoded = encodeRecord(view.payload, view.expiresAt);
        batch.put(fullKey, encoded, { valueEncoding: "buffer" } as any);
        if (view.expiresAt !== undefined) batch.put(ttlIndexKey(view.expiresAt, fullKey), "", { valueEncoding: "utf8" } as any);
        bytes += encoded.length;
        writes++;
      }
      await batch.write();
      for (const [fullKey, view] of views) if (view.dirty) this.cache.invalidate(fullKey);
      this.metrics.writes += writes;
      this.metrics.deletes += deletes;
      this.metrics.bytesWritten += bytes;
      return { ok: true, results };
    });
  }

  /**
   * Compare-and-set: stores `value` only if the key's current value deeply
   * equals `expected` (`expected` undefined: only if the key does not exist).
   * True when the value was written.
   */
  async cas(key: string, expected: any, value: any, options: { ttl?: number } = {}): Promise<boolean> {
    const check: AtomicCheck = expected === undefined ? { key, exists: false } : { key, equals: expected };
    const result = await this.atomic({ checks: [check], operations: [{ type: "set", key, value, ttl: options?.ttl }] });
    return result.ok;
  }

  // ---------------------------------------------------------------------------
  // Storage management, monitoring and maintenance (local databases only).
  // These are not data-catalog operations: remote API-key callers cannot reach
  // them; the CLI reaches them through the loopback control channel.
  // ---------------------------------------------------------------------------

  /** True while client writes are rejected (read-only mode or maintenance). */
  get readOnly(): boolean {
    return this.writeBlockReason() !== undefined;
  }

  /** Turns read-only mode on or off. Background TTL cleanup keeps running either way. */
  async setReadOnly(readOnly: boolean, reason?: string): Promise<void> {
    if (typeof readOnly !== "boolean") throw new TypeError("setReadOnly() takes a boolean");
    this.readOnlyReason = readOnly ? (reason || "the database is in read-only mode") : undefined;
  }

  /** @internal Counts an open RESP connection; call connectionClosed() when it ends. */
  connectionOpened(): void { this.metrics.connectionOpened(); }
  /** @internal */
  connectionClosed(): void { this.metrics.connectionClosed(); }
  /** @internal Counts a Redis command a RESP client sent that SSDiskDB does not implement. */
  recordUnsupportedCommand(name: string): void { this.metrics.recordUnsupportedCommand(name); }

  /** Liveness and readiness: storage reachable, enough disk space, TTL worker running. */
  async health(): Promise<HealthReport> {
    const storage: HealthReport["checks"]["storage"] = { ok: false };
    const started = performance.now();
    try {
      const status = (this.db as any).status;
      if (status !== undefined && status !== "open") throw new Error(`LevelDB is ${status}`);
      await this.db.get("config:format:health-probe");
      storage.ok = true;
      storage.latencyMs = Math.round((performance.now() - started) * 1000) / 1000;
    } catch (error: any) {
      storage.error = error?.message ?? String(error);
    }
    const volume = this.storagePath ? await volumeStats(this.storagePath) : undefined;
    const disk = {
      ok: volume === undefined || volume.freeBytes >= this.minFreeBytes,
      freeBytes: volume?.freeBytes,
      totalBytes: volume?.totalBytes,
      minFreeBytes: this.minFreeBytes
    };
    const ttl = { ok: this.ttlEngine.isRunning };
    const reason = this.writeBlockReason();
    const writable = reason ? { ok: false, reason } : { ok: true };
    const status = !storage.ok ? "error" : !disk.ok || !ttl.ok ? "degraded" : "ok";
    return { status, checks: { storage, disk, ttl, writable } };
  }

  /** Database information: disk, cache, metrics, LevelDB statistics. `countKeys` scans the keyspace. */
  async info(options: { countKeys?: boolean } = {}): Promise<DatabaseInfo> {
    const volume = this.storagePath ? await volumeStats(this.storagePath) : undefined;
    const property = (name: string): string | undefined => {
      try {
        const getProperty = (this.db as any).getProperty;
        return typeof getProperty === "function" ? String(getProperty.call(this.db, name)) : undefined;
      } catch {
        return undefined;
      }
    };
    const memory = Number(property("leveldb.approximate-memory-usage"));
    const filesPerLevel: number[] = [];
    for (let level = 0; level < 7; level++) {
      const files = Number(property(`leveldb.num-files-at-level${level}`));
      if (!Number.isFinite(files)) break;
      filesPerLevel.push(files);
    }
    return {
      storagePath: this.storagePath,
      durability: this.durability,
      readOnly: this.readOnly,
      readOnlyReason: this.writeBlockReason(),
      uptimeMs: this.metrics.snapshot().uptimeMs,
      disk: {
        usageBytes: this.storagePath ? await directorySize(this.storagePath) : undefined,
        freeBytes: volume?.freeBytes,
        totalBytes: volume?.totalBytes
      },
      cache: this.cache.stats(),
      stats: this.metrics.snapshot(),
      keys: options?.countKeys ? await this.dbsize() : undefined,
      leveldb: {
        approximateMemoryUsage: Number.isFinite(memory) ? memory : undefined,
        filesPerLevel: filesPerLevel.length > 0 ? filesPerLevel : undefined,
        compactionStats: property("leveldb.stats")
      },
      backups: this.backupScheduler?.status()
    };
  }

  /** Where the space goes: size by type, namespace and key, time to expiry, and the files on disk. Scans the keyspace. */
  async usage(options: UsageOptions = {}): Promise<UsageReport> {
    return analyzeUsage(this.db, this.storagePath, options);
  }

  /** Metrics in the Prometheus text format. */
  async metricsText(): Promise<string> {
    const volume = this.storagePath ? await volumeStats(this.storagePath) : undefined;
    const cache = this.cache.stats();
    return renderPrometheus(this.metrics, {
      diskUsageBytes: this.storagePath ? await directorySize(this.storagePath) : undefined,
      diskFreeBytes: volume?.freeBytes,
      cacheEntries: cache.entries,
      cacheBytes: cache.bytes,
      cacheEvictions: cache.evictions,
      readOnly: this.readOnly
    });
  }

  /** Compacts the whole key range (reclaims space from deleted and overwritten records). */
  async compact(): Promise<void> {
    const compactRange = (this.db as any).compactRange;
    if (typeof compactRange !== "function") throw new Error("This storage engine does not support compaction");
    await compactRange.call(this.db, "\u0000", "\u{10ffff}");
  }

  /** Cache statistics (entries, bytes, evictions, policy). */
  async cacheStats(): Promise<CacheStats> {
    return this.cache.stats();
  }

  /** Drops cached string keys starting with `keyPrefix` (all entries when omitted). */
  async cacheInvalidate(keyPrefix?: string): Promise<number> {
    if (keyPrefix === undefined) {
      const entries = this.cache.size;
      this.cache.clear();
      return entries;
    }
    if (typeof keyPrefix !== "string") throw new TypeError("cacheInvalidate() prefix must be a string");
    return this.cache.invalidatePrefix(this.getFullKey("s", keyPrefix));
  }

  /**
   * Loads string keys starting with `keyPrefix` into the cache (warm-up /
   * preloading), up to `limit` keys. Each key is read under its lock, so a
   * concurrent write can never leave a stale entry. Returns how many were cached.
   */
  async cacheWarm(keyPrefix = "", limit?: number): Promise<number> {
    if (!this.cache.isEnabled) return 0;
    if (typeof keyPrefix !== "string") throw new TypeError("cacheWarm() prefix must be a string");
    const max = limit === undefined ? this.cache.stats().maxEntries : nonNegativeInteger(limit, "limit");
    const prefix = this.getFullKey("s", keyPrefix);
    let warmed = 0;
    let chunk: string[] = [];
    const load = async () => {
      const keys = chunk;
      chunk = [];
      await this.withKeyLocks(keys, async () => {
        const records = await this.readRecords(keys);
        const now = Date.now();
        records.forEach((record, index) => {
          if (!record || (record.expiresAt !== undefined && record.expiresAt <= now)) return;
          if (this.cache.set(keys[index], { value: Buffer.from(record.payload), expiresAt: record.expiresAt }, true)) warmed++;
        });
      });
    };
    for await (const rawKey of this.db.keys({ gte: prefix, lte: `${prefix}\uffff` })) {
      if (warmed + chunk.length >= max) break;
      chunk.push(String(rawKey));
      if (chunk.length >= 256) await load();
    }
    if (chunk.length > 0) await load();
    return warmed;
  }

  /**
   * Scans every key and checks that records decode and that the TTL and
   * sorted-set indexes agree with the records. With `repair`, missing index
   * rows are written and orphaned ones removed (each fix re-checks the record
   * under its key lock). LevelDB itself verifies block checksums while reading;
   * a corrupt table file is reported as engineError (try `ssdiskdb repair`).
   */
  async checkIntegrity(options: { repair?: boolean } = {}): Promise<IntegrityReport> {
    const repair = options?.repair === true;
    if (repair) this.assertWritable();
    const report: IntegrityReport = {
      ok: false, scannedKeys: 0, records: 0, recordsByType: {}, expiredPending: 0, corrupt: [], corruptCount: 0,
      staleTtlRows: 0, missingTtlRows: 0, orphanIndexRows: 0, missingIndexRows: 0, unknownKeys: 0, repaired: 0
    };
    let structuralRepairs = 0;
    const CHUNK = 500;
    const ttlRows: Array<{ indexKey: string; fullKey: string; expiresAt: number }> = [];
    const expiring: Array<{ fullKey: string; expiresAt: number }> = [];
    const indexRows: Array<{ indexKey: string; fullKey: string; score: number }> = [];
    const members: Array<{ fullKey: string; indexKey: string }> = [];
    const rawGet = async (keys: string[]) => (await this.db.getMany(keys, { valueEncoding: "buffer" } as any)) as Array<Buffer | undefined>;

    const verifyTtlRows = async () => {
      const rows = ttlRows.splice(0);
      const values = await rawGet(rows.map((row) => row.fullKey));
      for (let i = 0; i < rows.length; i++) {
        const value = values[i];
        if (value !== undefined && decodeRecord(Buffer.from(value)).expiresAt === rows[i].expiresAt) continue;
        report.staleTtlRows++;
        if (repair) await this.withKeyLock(rows[i].fullKey, async () => {
          const current = await this.readRecord(rows[i].fullKey);
          if (current?.expiresAt === rows[i].expiresAt) return;
          await this.db.del(rows[i].indexKey);
          report.repaired++;
        });
      }
    };
    const verifyExpiring = async () => {
      const rows = expiring.splice(0);
      const values = await rawGet(rows.map((row) => ttlIndexKey(row.expiresAt, row.fullKey)));
      for (let i = 0; i < rows.length; i++) {
        if (values[i] !== undefined) continue;
        report.missingTtlRows++;
        if (repair) await this.withKeyLock(rows[i].fullKey, async () => {
          const current = await this.readRecord(rows[i].fullKey);
          if (current?.expiresAt !== rows[i].expiresAt) return;
          await this.db.put(ttlIndexKey(rows[i].expiresAt, rows[i].fullKey), "", { valueEncoding: "utf8" } as any);
          report.repaired++;
          structuralRepairs++;
        });
      }
    };
    const verifyIndexRows = async () => {
      const rows = indexRows.splice(0);
      const values = await rawGet(rows.map((row) => row.fullKey));
      for (let i = 0; i < rows.length; i++) {
        const value = values[i];
        const expected = value === undefined ? [] : zsetCompanionKeys(rows[i].fullKey, decodeRecord(Buffer.from(value)).payload);
        if (expected.includes(rows[i].indexKey)) continue;
        report.orphanIndexRows++;
        if (repair) await this.withKeyLock(rows[i].fullKey, async () => {
          const current = await this.readRecord(rows[i].fullKey);
          if (current && zsetCompanionKeys(rows[i].fullKey, current.payload).includes(rows[i].indexKey)) return;
          await this.db.del(rows[i].indexKey);
          report.repaired++;
          structuralRepairs++;
        });
      }
    };
    const verifyMembers = async () => {
      const rows = members.splice(0);
      const values = await rawGet(rows.map((row) => row.indexKey));
      for (let i = 0; i < rows.length; i++) {
        if (values[i] !== undefined) continue;
        report.missingIndexRows++;
        if (repair) await this.withKeyLock(rows[i].fullKey, async () => {
          const current = await this.readRecord(rows[i].fullKey);
          if (!current || !zsetCompanionKeys(rows[i].fullKey, current.payload).includes(rows[i].indexKey)) return;
          await this.db.put(rows[i].indexKey, encodeRecord(EMPTY, current.expiresAt), { valueEncoding: "buffer" } as any);
          report.repaired++;
          structuralRepairs++;
        });
      }
    };

    const now = Date.now();
    try {
      for await (const [rawKey, rawValue] of this.db.iterator({ valueEncoding: "buffer" } as any)) {
        const key = String(rawKey);
        report.scannedKeys++;
        if (key.startsWith("config:")) continue;
        if (key.startsWith("ttl/")) {
          const firstSlash = 3;
          const secondSlash = key.indexOf("/", firstSlash + 1);
          const expiresAt = Number(key.substring(firstSlash + 1, secondSlash));
          if (secondSlash < 0 || !Number.isSafeInteger(expiresAt)) {
            report.unknownKeys++;
            continue;
          }
          ttlRows.push({ indexKey: key, fullKey: key.substring(secondSlash + 1), expiresAt });
          if (ttlRows.length >= CHUNK) await verifyTtlRows();
          continue;
        }
        if (key.startsWith("zs:")) {
          const parsed = parseAnyZsetIndexKey(key);
          if (!parsed) {
            report.unknownKeys++;
            continue;
          }
          indexRows.push({ indexKey: key, fullKey: storageKey("z", parsed.name, parsed.member), score: parsed.score });
          if (indexRows.length >= CHUNK) await verifyIndexRows();
          continue;
        }
        const parsed = parseStorageKey(key);
        if (!parsed) {
          report.unknownKeys++;
          continue;
        }
        const raw = Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue));
        let record: ReturnType<typeof decodeRecord>;
        try {
          if (raw[0] === 1 && raw.length < 9) throw new Error("truncated expiry header");
          record = decodeRecord(raw);
          if (record.version === 1 && record.payload.length > 0 && ![0, 1, 2].includes(record.payload[0])) throw new Error("unknown payload tag");
          decodePayloadValue(record.payload);
        } catch (error) {
          if (error instanceof LegacyEncryptedValueError) {
            record = decodeRecord(raw);
          } else {
            report.corruptCount++;
            if (report.corrupt.length < 20) report.corrupt.push(readableStorageKey(key));
            continue;
          }
        }
        report.records++;
        const type = KIND_TYPE_NAMES[parsed.kind];
        report.recordsByType[type] = (report.recordsByType[type] ?? 0) + 1;
        if (record.expiresAt !== undefined) {
          if (record.expiresAt <= now) report.expiredPending++;
          expiring.push({ fullKey: key, expiresAt: record.expiresAt });
          if (expiring.length >= CHUNK) await verifyExpiring();
        }
        for (const indexKey of zsetCompanionKeys(key, record.payload)) {
          members.push({ fullKey: key, indexKey });
          if (members.length >= CHUNK) await verifyMembers();
        }
      }
      await verifyTtlRows();
      await verifyExpiring();
      await verifyIndexRows();
      await verifyMembers();
    } catch (error: any) {
      report.engineError = error?.message ?? String(error);
    }
    const structural = report.missingTtlRows + report.orphanIndexRows + report.missingIndexRows;
    report.ok = report.engineError === undefined && report.corruptCount === 0 && structural - structuralRepairs === 0;
    return report;
  }

  private backupHost(): BackupHost {
    return {
      snapshotRecords: () => this.snapshotRecords(),
      restoreRecords: (records) => this.restoreRecords(records),
      clearData: () => this.clearData(),
      beginMaintenance: (reason) => this.beginMaintenance(reason)
    };
  }

  /** Live data records in key order from one LevelDB iterator (one snapshot). */
  private async *snapshotRecords(): AsyncGenerator<RawRecord> {
    const now = Date.now();
    for await (const [rawKey, rawValue] of this.db.iterator({ valueEncoding: "buffer" } as any)) {
      const key = String(rawKey);
      if (key.startsWith("config:") || isDerivedKey(key) || !parseStorageKey(key)) continue;
      const raw = Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue));
      const { expiresAt } = decodeRecord(raw);
      if (expiresAt !== undefined && expiresAt <= now) continue;
      yield { key, raw: Buffer.from(raw) };
    }
  }

  /** Writes restored records with their TTL and index rows, replacing current values of those keys. */
  private async restoreRecords(records: RawRecord[]): Promise<void> {
    for (const record of records) {
      if (typeof record.key !== "string" || !parseStorageKey(record.key)) throw new BackupFormatError(`Refusing to restore unknown key ${JSON.stringify(record.key)}`);
    }
    const keys = [...new Set(records.map((record) => record.key))];
    await this.withKeyLocks(keys, async () => {
      const existing = await this.readRecords(keys);
      const batch = this.db.batch();
      keys.forEach((key, index) => {
        const current = existing[index];
        if (!current) return;
        if (current.expiresAt !== undefined) batch.del(ttlIndexKey(current.expiresAt, key));
        for (const companion of zsetCompanionKeys(key, current.payload)) batch.del(companion);
      });
      for (const record of records) {
        const { payload, expiresAt } = decodeRecord(record.raw);
        batch.put(record.key, record.raw as any, { valueEncoding: "buffer" } as any);
        if (expiresAt !== undefined) batch.put(ttlIndexKey(expiresAt, record.key), "", { valueEncoding: "utf8" } as any);
        for (const companion of zsetCompanionKeys(record.key, payload)) {
          batch.put(companion, encodeRecord(EMPTY, expiresAt), { valueEncoding: "buffer" } as any);
        }
      }
      await batch.write();
      for (const key of keys) this.cache.invalidate(key);
      this.metrics.writes += records.length;
    });
  }

  /** Deletes every data and derived row (not `config:`), in bounded batches. */
  private async clearData(): Promise<void> {
    let batch = this.db.batch();
    let pending = 0;
    for await (const rawKey of this.db.keys()) {
      const key = String(rawKey);
      if (key.startsWith("config:")) continue;
      batch.del(key);
      if (++pending >= 10_000) {
        await batch.write();
        batch = this.db.batch();
        pending = 0;
      }
    }
    await batch.write();
    this.cache.clear();
  }

  /** Rejects client writes, waits for in-flight keyed operations, and returns the function that ends it. */
  private async beginMaintenance(reason: string): Promise<() => void> {
    if (this.readOnlyReason) throw new ReadOnlyError(this.readOnlyReason);
    if (this.maintenanceReason) throw new Error(`Another maintenance task is running (${this.maintenanceReason})`);
    this.maintenanceReason = reason;
    await Promise.all([...this.keyTails.values()]);
    return () => { this.maintenanceReason = undefined; };
  }

  /** Writes a consistent, point-in-time backup file (gzip by default; AES-256-GCM with a passphrase). */
  async backup(file: string, options: BackupOptions = {}): Promise<BackupResult> {
    return createBackup(this.backupHost(), file, options);
  }

  /** Verifies a backup completely, then restores it ("replace" by default, or "merge"). */
  async restore(file: string, options: RestoreOptions = {}): Promise<RestoreResult> {
    return restoreBackup(this.backupHost(), file, options);
  }

  /** Runs the scheduled backup now (requires the `backup` connect option). */
  async backupNow(): Promise<BackupResult | undefined> {
    if (!this.backupScheduler) throw new Error("Scheduled backups are not configured; pass the backup option to connect()");
    return this.backupScheduler.runNow();
  }

  /** The managed backup folder: `<database>/backups`, or the scheduled backup directory if there is one. */
  backups(): BackupManager {
    if (!this.storagePath || !this.configStore) throw new TypeError("Backups can only be managed on the server that owns the database");
    return this.backupManager ??= new BackupManager(
      { backup: (file, options) => this.backup(file, options), restore: (file, options) => this.restore(file, options) },
      this.configStore,
      this.backupScheduler?.status().directory ?? path.join(this.storagePath, "backups"),
      this.backupScheduler !== undefined
    );
  }

  /** Runs a BackupManager action by name, for the CLI. */
  async manageBackups(action: string, input: Record<string, unknown> = {}): Promise<unknown> {
    return this.backups().run(action, input);
  }

  /** Status of scheduled backups, if configured. */
  backupStatus(): BackupScheduleStatus | undefined {
    return this.backupScheduler?.status();
  }

  /** Exports every live record as readable JSON Lines: {type, key, field?, value, expiresAt?}. */
  async exportData(file: string): Promise<ExportResult> {
    return writeExport(this.backupHost(), file, (record) => {
      const parsed = parseStorageKey(record.key);
      if (!parsed) return undefined;
      const { payload, expiresAt } = decodeRecord(record.raw);
      const line: Record<string, unknown> = { type: KIND_TYPE_NAMES[parsed.kind], key: parsed.name };
      if (parsed.field !== undefined) line.field = parsed.field;
      line.value = toWire(decodePayloadValue(payload));
      if (expiresAt !== undefined) line.expiresAt = expiresAt;
      return line;
    });
  }

  /** Imports a file written by exportData(). Every line is validated before anything is written. */
  async importData(file: string, options: ImportOptions = {}): Promise<ImportResult> {
    return readImport(this.backupHost(), file, (line, lineNumber) => {
      const where = `Line ${lineNumber}`;
      const kind = DATA_PREFIXES.find((prefix) => KIND_TYPE_NAMES[prefix] === line.type);
      if (!kind) throw new BackupFormatError(`${where}: unknown type ${JSON.stringify(line.type)}`);
      if (typeof line.key !== "string") throw new BackupFormatError(`${where}: key must be a string`);
      const fielded = kind === "h" || kind === "z";
      if (fielded !== (typeof line.field === "string")) {
        throw new BackupFormatError(`${where}: ${fielded ? "hash and zset lines need a string field" : "only hash and zset lines have a field"}`);
      }
      if (!("value" in line)) throw new BackupFormatError(`${where}: value is missing`);
      const value = fromWire(line.value);
      if (kind === "z" && (typeof value !== "number" || !Number.isFinite(value))) throw new BackupFormatError(`${where}: a zset value must be a finite score`);
      const expiresAt = line.expiresAt;
      if (expiresAt !== undefined && (typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt < 0)) {
        throw new BackupFormatError(`${where}: expiresAt must be a millisecond timestamp`);
      }
      return {
        key: storageKey(kind, line.key, fielded ? (line.field as string) : undefined),
        raw: encodeRecord(encodePayloadValue(value), expiresAt as number | undefined)
      };
    }, options);
  }

  async getAllKeys(): Promise<{ key: string; value: any }[]> {
    const list: { key: string; value: any }[] = [];
    for await (const [key, value] of this.db.iterator({ valueEncoding: "buffer" } as any)) {
      if (!key.startsWith("config:") && !isDerivedKey(key)) {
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
    const entries: KeyPageResult["entries"] = [];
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
      if (key.startsWith("config:") || isDerivedKey(key)) continue;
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
        json: "json",
        rl: "ratelimit"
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
      entries.push({
        key,
        value: this.decodePayload(record.payload),
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt })
      });
      lastKey = key;
    }

    return { cursor: hasMore ? lastKey : null, entries };
  }

  /** Deletes every key (configuration and accounts are kept), in bounded batches. */
  async flush(): Promise<void> {
    await this.clearData();
  }

  async flushNamespace(serverId: string): Promise<void> {
    const prefixes = DATA_PREFIXES.map((kind) => storagePrefix(kind, serverNamespacePrefix(serverId)));
    const dataKeys = new Set<string>();
    for (const prefix of prefixes) {
      for await (const key of this.db.keys({ gte: prefix, lte: `${prefix}\uffff` })) dataKeys.add(String(key));
    }
    const indexPrefix = zsetIndexNamePrefix(serverNamespacePrefix(serverId));
    for await (const key of this.db.keys({ gte: indexPrefix, lte: `${indexPrefix}\uffff` })) dataKeys.add(String(key));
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

  async startDashboard(port: number = 8971, tls?: DashboardTlsOptions, host?: string): Promise<void> {
    if (this.dashboardServer) {
      return;
    }
    this.dashboardServer = await startDashboardServer(this, port, () => this.getCredentials(), tls, host);
    this.openListeners.dashboard = { port: this.dashboardServer.port ?? port, ...(host ? { host } : {}), tls: Boolean(tls) };
    if (this.storagePath && this.configStore) this.backups().start();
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
    if (this.closed) return;
    this.closed = true;
    if (this.backupScheduler) await this.backupScheduler.stop();
    if (this.backupManager) await this.backupManager.stop();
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

/**
 * 0.5 keeps a score index for sorted sets (zs: rows, see keys.ts). Databases
 * written by earlier versions get it built once, in bounded batches; the
 * marker is written last, so an interrupted build simply runs again (every
 * write is an idempotent put).
 */
const ZSET_INDEX_MARKER = "config:format:zset_index_v1";

async function buildZsetIndex(db: Level<string, string>): Promise<void> {
  if ((await db.get(ZSET_INDEX_MARKER, { valueEncoding: "utf8" } as any)) !== undefined) return;
  let batch = db.batch();
  let pending = 0;
  for await (const [rawKey, rawValue] of db.iterator({ gte: "z:", lt: "z;", valueEncoding: "buffer" } as any)) {
    const key = String(rawKey);
    const { payload, expiresAt } = decodeRecord(Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue)));
    for (const companion of zsetCompanionKeys(key, payload)) {
      batch.put(companion, encodeRecord(EMPTY, expiresAt) as any, { valueEncoding: "buffer" } as any);
      pending++;
    }
    if (pending >= 5000) {
      await batch.write();
      batch = db.batch();
      pending = 0;
    }
  }
  batch.put(ZSET_INDEX_MARKER, String(Date.now()), { valueEncoding: "utf8" } as any);
  await batch.write();
}

class RemoteSSDiskDBClient implements SSDiskDBClient {
  public remoteUrl: string;
  public apiKey: string;
  public serverId: string;
  private heartbeatInterval?: ReturnType<typeof setInterval>;
  private dashboardServer?: DashboardServer;
  /** Deadline of one RPC call (requestTimeoutMs, as the gRPC client); undefined = wait as long as the server takes. */
  private readonly timeoutMs?: number;

  constructor(remoteUrl: string, apiKey: string, serverId: string, requestTimeoutMs?: number) {
    this.remoteUrl = remoteUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.serverId = serverId;
    this.timeoutMs = requestTimeoutMs;
  }

  /** An abort signal for one call, or none. The handshake and heartbeat get at least 5 s: they are not on a request path. */
  private deadline(min = 0): AbortSignal | undefined {
    if (this.timeoutMs === undefined) return undefined;
    return AbortSignal.timeout(Math.max(this.timeoutMs, min));
  }

  async handshake(): Promise<void> {
    try {
      const res = await fetch(`${this.remoteUrl}/api/handshake`, {
        method: "GET",
        redirect: "manual",
        signal: this.deadline(5000),
        headers: {
          "X-API-Key": this.apiKey,
          "X-Server-Id": this.serverId
        }
      });
      this.refuseRedirect(res);
      if (res.status === 403) {
        throw new Error(`Forbidden: Invalid API Key or Server ID ("${this.serverId}")`);
      }
      if (!res.ok) {
        throw new Error(`Handshake failed: Server returned ${res.status}`);
      }
      this.startHeartbeat();
    } catch (err: any) {
      if (err.message.includes("Forbidden") || err.message.includes("Handshake") || err.message.includes("redirected")) {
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

  /**
   * Redirects are never followed: fetch turns a redirected POST into a GET without its body, so a server behind a
   * proxy that sends http:// to https:// answered every call with "Not Found" while the GET handshake still passed.
   * Say what to change instead.
   */
  private refuseRedirect(res: Response): void {
    const redirected = res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
    if (!redirected) return;
    const to = res.headers.get("location");
    const https = this.remoteUrl.startsWith("http://") && (!to || to.startsWith("https://"));
    throw new Error(
      `The server redirected ${this.remoteUrl}${to ? ` to ${to}` : ""}. ` +
      (https
        ? `It is served over HTTPS: connect with ssdiskdb+https://<api-key>@<host>/<server-id> (or remoteUrl: "https://...").`
        : `Connect to the address it redirects to.`)
    );
  }

  private async sendHeartbeat(): Promise<void> {
    try {
      const res = await fetch(`${this.remoteUrl}/api/heartbeat`, {
        method: "POST",
        redirect: "manual",
        signal: this.deadline(5000),
        headers: {
          "X-API-Key": this.apiKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ serverId: this.serverId })
      });
      this.refuseRedirect(res);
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
    let res: Response;
    try {
      res = await fetch(`${this.remoteUrl}/api/rpc`, {
      method: "POST",
      redirect: "manual",
      signal: this.deadline(),
      headers: {
        "X-API-Key": this.apiKey,
        "X-Server-Id": this.serverId,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action, args: toWire(args), wire: 2 })
      });
    } catch (err: any) {
      if (err?.name === "TimeoutError") throw new Error(`SSDiskDB request "${action}" timed out after ${this.timeoutMs} ms`);
      throw err;
    }
    this.refuseRedirect(res);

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

  async scanKeys(options: ScanKeysOptions = {}): Promise<ScanKeysResult> {
    return this.request("scanKeys", [options]);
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

  async zrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<any> {
    return this.request("zrange", options === undefined ? [name, start, stop] : [name, start, stop, options]);
  }

  async zrevrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<any> {
    return this.request("zrevrange", options === undefined ? [name, start, stop] : [name, start, stop, options]);
  }

  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options?: ZRangeByScoreOptions): Promise<any> {
    return this.request("zrangebyscore", options === undefined ? [name, min, max] : [name, min, max, options]);
  }

  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options?: ZRangeByScoreOptions): Promise<any> {
    return this.request("zrevrangebyscore", options === undefined ? [name, max, min] : [name, max, min, options]);
  }

  async zrevrank(name: string, key: string): Promise<number | undefined> {
    return this.request("zrevrank", [name, key]);
  }

  async zcount(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    return this.request("zcount", [name, min, max]);
  }

  async zincrby(name: string, key: string, increment: number): Promise<number> {
    return this.request("zincrby", [name, key, increment]);
  }

  async zremrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    return this.request("zremrangebyscore", [name, min, max]);
  }

  async atomic(request: AtomicRequest): Promise<AtomicResult> {
    return this.request("atomic", [request]);
  }

  async cas(key: string, expected: any, value: any, options?: { ttl?: number }): Promise<boolean> {
    return this.request("cas", options === undefined ? [key, expected, value] : [key, expected, value, options]);
  }

  async rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    return this.request("rateLimit", [key, options]);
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

  async startDashboard(port: number = 8971, tls?: DashboardTlsOptions, host?: string): Promise<void> {
    if (this.dashboardServer) {
      return;
    }
    this.dashboardServer = await startDashboardServer(this, port, async () => {
      return { username: "admin", passwordHash: "" };
    }, tls, host);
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
        value: entry.value,
        ...(entry.expiresAt === undefined ? {} : { expiresAt: entry.expiresAt })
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
  return /^ssdiskdb(\+grpc|\+https)?(\+encry)?:\/\//.test(value);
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
    const match = uri.match(/^ssdiskdb(?:\+https)?:\/\/([^@]+)@([^/]+)\/([^?#]+)$/);
    if (!match) {
      throw new Error("Invalid connection URI format");
    }
    return {
      remoteUrl: `${uri.startsWith("ssdiskdb+https:") ? "https" : "http"}://${match[2]}`,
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
  const local = (typeof pathOrOptions === "object" && pathOrOptions) ? pathOrOptions : (options ?? {});
  const storageOptions: StorageOptions | undefined = local.storage;
  const backupOptions: BackupScheduleOptions | undefined = local.backup;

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
    const client = new RemoteSSDiskDBClient(remoteUrl, apiKey, serverId,
      pathOrOptions && typeof pathOrOptions === "object" ? pathOrOptions.requestTimeoutMs : options?.requestTimeoutMs);
    await client.handshake();
    if (startDashboard) {
      await client.startDashboard(dashboardPort, dashboardTls);
    }
    return client;
  }

  const { Level: LevelDatabase } = await import("level");
  const levelDb = new LevelDatabase(storagePath, levelOpenOptions(storageOptions) as any);
  await levelDb.open();
  let config: ConfigStore;
  try {
    config = await ConfigStore.open(storagePath);
    await importLegacyLevelConfig(levelDb, config);
    await migrateNamespacePrefixes(levelDb, config);
    await migrateFieldKeys(levelDb, config, storagePath);
    await buildZsetIndex(levelDb);
  } catch (error) {
    await levelDb.close();
    throw error;
  }
  let client: LocalSSDBClient;
  try {
    client = new LocalSSDBClient(levelDb, ttlOptions, cacheOptions, config, limits, {
      storagePath,
      storage: storageOptions,
      backup: backupOptions
    });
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

/** Maintenance methods available on a local database (see DatabaseCore). */
export interface LocalDatabaseAdmin {
  /** The backup folder, its schedule and the connected object storage, as the dashboard's Backups page uses them. */
  backups(): BackupManager;
  health(): Promise<HealthReport>;
  info(options?: { countKeys?: boolean }): Promise<DatabaseInfo>;
  metricsText(): Promise<string>;
  checkIntegrity(options?: { repair?: boolean }): Promise<IntegrityReport>;
  usage(options?: UsageOptions): Promise<UsageReport>;
  compact(): Promise<void>;
  setReadOnly(readOnly: boolean, reason?: string): Promise<void>;
  cacheStats(): Promise<CacheStats>;
  cacheInvalidate(keyPrefix?: string): Promise<number>;
  cacheWarm(keyPrefix?: string, limit?: number): Promise<number>;
  backup(file: string, options?: BackupOptions): Promise<BackupResult>;
  restore(file: string, options?: RestoreOptions): Promise<RestoreResult>;
  backupNow(): Promise<BackupResult | undefined>;
  exportData(file: string): Promise<ExportResult>;
  importData(file: string, options?: ImportOptions): Promise<ImportResult>;
  /** rateLimit() activity with the most refused keys (local only: it names keys). */
  rateLimitActivity(top?: number): RateLimitActivityReport;
}

const FORWARDED_METHODS = [
  ...new Set([
    ...DATA_OPERATIONS.map((operation) => operation.name),
    "health", "info", "metricsText", "checkIntegrity", "compact", "setReadOnly", "cacheStats", "cacheInvalidate", "cacheWarm",
    "backup", "restore", "backupNow", "exportData", "importData", "rateLimitActivity",
    "multi", "exec", "discard", "watch", "unwatch",
    "publish", "subscribe", "unsubscribe", "psubscribe", "punsubscribe", "pubsubChannels", "pubsubNumsub",
    "startGrpcServer", "startRespServer", "startDashboard", "setCredentials", "getCredentials"
  ])
];

/**
 * The native SSDiskDB API as a class: `new SSDiskDB(path?, options?)` takes
 * the same arguments as connect() and opens the database in the background;
 * every method waits for it. Call `await db.open()` to surface open errors
 * early (a wrong path, a folder locked by another process), and `await
 * db.close()` when done.
 *
 *   import SSDiskDB from "@manojgowdain/ssdiskdb";
 *   const db = new SSDiskDB("./data");
 *   await db.set("user:1", "Manoj");
 *
 * Maintenance methods (backup, health, ...) exist only for local databases;
 * on a remote connection they reject with a TypeError.
 */
export class SSDiskDB {
  /** Same as the module's connect(): resolves once the database is open. */
  static connect = connect;
  private readonly opening: Promise<SSDiskDBClient>;
  private closed = false;

  constructor(pathOrOptions?: string | ConnectOptions, options?: ConnectOptions) {
    this.opening = connect(pathOrOptions, options);
    // Reported by open() or the first method call, never as an unhandled rejection.
    this.opening.catch(() => undefined);
  }

  /** Waits until the database is open; rejects with the open error, if any. */
  async open(): Promise<this> {
    await this.opening;
    return this;
  }

  /** The underlying client (local DatabaseCore or a remote client). */
  async client(): Promise<SSDiskDBClient> {
    return this.opening;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    let client: SSDiskDBClient;
    try {
      client = await this.opening;
    } catch {
      return;
    }
    await client.close();
  }

  async *streamScan(options?: ScanOptions): AsyncIterable<{ key: string; value: any }> {
    yield* (await this.opening).streamScan(options);
  }

  async getAllKeys(): Promise<{ key: string; value: any }[]> {
    return (await this.opening).getAllKeys();
  }
}

export interface SSDiskDB extends Omit<SSDiskDBClient, "close" | "streamScan">, LocalDatabaseAdmin {}

for (const name of FORWARDED_METHODS) {
  if (Object.prototype.hasOwnProperty.call(SSDiskDB.prototype, name)) continue;
  Object.defineProperty(SSDiskDB.prototype, name, {
    configurable: true,
    writable: true,
    value: async function (this: SSDiskDB, ...args: unknown[]) {
      if ((this as any).closed) throw new Error("This SSDiskDB instance is closed");
      const client = await (this as any).opening;
      const method = client[name];
      if (typeof method !== "function") throw new TypeError(`${name}() is only available on a local database`);
      return method.apply(client, args);
    }
  });
}

export default SSDiskDB;

