import type { Queue, Topic, Lock, LockOptions, Lease, Election } from "./helpers.ts";
// Types of the SSDiskDB 1.0 remote client. The method signatures are those of
// the 0.x SSDiskDBClient (legacy/node-0.x/core/index.ts), without the members
// that only a local, embedded database had: starting servers or a dashboard,
// dashboard credentials and raw key pages.

export interface LatencySummary {
  count: number;
  /** Mean latency in milliseconds. */
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface OperationStats extends LatencySummary {
  errors: number;
}

export interface StatsSnapshot {
  reads: number;
  writes: number;
  deletes: number;
  expiredKeys: number;
  cacheHits: number;
  cacheMisses: number;
  operationsPerSecond: number;
  activeConnections: number;
  bytesRead: number;
  bytesWritten: number;
  ttlCleanupRuns: number;
  ttlCleanupKeysDeleted: number;
  /** Operations that threw, across all operations. */
  errors: number;
  /** Latency of read-only operations. */
  readLatency: LatencySummary;
  /** Latency of operations that may write. */
  writeLatency: LatencySummary;
  /** Per-operation call counts, errors and latency, for operations called at least once. */
  operations: Record<string, OperationStats>;
  /** Milliseconds since this database was opened. */
  uptimeMs: number;
  /** Redis commands clients sent over RESP that SSDiskDB does not implement, with counts. */
  unsupportedCommands: Record<string, number>;
  /** rateLimit() calls and how many were refused. No key names: remote API keys can read stats(). */
  rateLimits: { checks: number; refused: number };
}

/** A live subscription: unsubscribe() stops it. */
export interface PubSubSubscription {
  unsubscribe(): void;
}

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

export interface SSDiskDBClient {
  /** @deprecated Always throws: a remote connection has no transaction session. Use {@link SSDiskDBClient.atomic}. */
  multi(): Promise<true>;
  /** @deprecated Always throws: a remote connection has no transaction session. Use {@link SSDiskDBClient.atomic}. */
  exec(): Promise<any[]>;
  /** @deprecated Always throws: a remote connection has no transaction session. Use {@link SSDiskDBClient.atomic}. */
  discard(): Promise<true>;
  /** @deprecated Always throws: a remote connection has no transaction session. Use {@link SSDiskDBClient.atomic}. */
  watch(keys: string[]): Promise<true>;
  /** @deprecated Always throws: a remote connection has no transaction session. Use {@link SSDiskDBClient.atomic}. */
  unwatch(): Promise<true>;
  /** Publishes on a subject; returns how many subscribers received it. */
  publish(subject: string, message: string): Promise<number>;
  /** Receives messages on a subject (NATS rules: "*" one token, ">" the rest). */
  subscribe(subject: string, listener: (message: string, subject: string, replyTo?: string) => void): Promise<PubSubSubscription>;
  /** Sends a request and waits for one reply. */
  request(subject: string, message: string, options?: { timeoutMs?: number }): Promise<string>;
  /** Runs any engine operation by name. */
  call(operation: string, ...args: unknown[]): Promise<any>;
  /** A job queue (step 12.9). */
  queue<T = any>(name: string): Queue<T>;
  /** An event topic: a stream with consumer groups. */
  topic<F = Record<string, any>>(name: string): Topic<F>;
  /** A distributed lock with fencing tokens. */
  lock(name: string, options?: LockOptions): Lock;
  /** Runs fn while holding a lock, renewing it in the background. */
  withLock<R>(name: string, fn: (lease: Lease) => R | Promise<R>, options?: LockOptions & { wait?: number }): Promise<R>;
  /** Campaigns for leader of a group until stopped. */
  electLeader(group: string, options?: { candidate?: string; ttl?: number; onChange?: (isLeader: boolean) => void }): Election;
  unsubscribe(channel?: string): Promise<number>;
  psubscribe(pattern: string, listener: (channel: string, message: string) => void): Promise<PubSubSubscription>;
  punsubscribe(pattern?: string): Promise<number>;
  /** @deprecated Always throws. Use PUBSUB with a Redis library on the server's Redis port. */
  pubsubChannels(pattern?: string): Promise<string[]>;
  /** @deprecated Always throws. Use PUBSUB with a Redis library on the server's Redis port. */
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
}
