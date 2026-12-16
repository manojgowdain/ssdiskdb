import { Buffer } from "node:buffer";
/**
 * Lightweight runtime metrics.
 *
 * Counters are updated synchronously on the hot path. Latencies go into
 * fixed-size log-linear histograms (no per-sample allocation), from which
 * p50/p95/p99 are read on demand. `stats()` snapshots everything cheaply.
 */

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

/** Most keys whose refusals RateLimitActivity remembers; the least recently refused goes first. */
const RATE_LIMIT_KEYS = 100;

/**
 * rateLimit() activity since the process started: totals, and refusal counts
 * for at most 100 keys, so memory stays bounded however many keys are limited.
 */
export class RateLimitActivity {
  checks = 0;
  refused = 0;
  /** Refusals per key, in order of the last refusal (oldest first). */
  private readonly byKey = new Map<string, number>();

  record(key: string, allowed: boolean): void {
    this.checks++;
    if (allowed) return;
    this.refused++;
    const count = (this.byKey.get(key) ?? 0) + 1;
    this.byKey.delete(key);
    this.byKey.set(key, count);
    if (this.byKey.size > RATE_LIMIT_KEYS) this.byKey.delete(this.byKey.keys().next().value!);
  }

  /** The n most refused keys, most first; ties go to the most recently refused. */
  top(n: number): Array<{ key: string; refused: number }> {
    return [...this.byKey].reverse()
      .map(([key, refused]) => ({ key, refused }))
      .sort((a, b) => b.refused - a.refused)
      .slice(0, Math.max(0, n));
  }
}

/**
 * Sub-buckets per power of two. 4 gives at most ~19% relative error on a
 * percentile, which is plenty for p50/p95/p99 dashboards.
 */
const SUB_BUCKETS = 4;
/** Smallest tracked latency: 1 microsecond. Largest: 2^30 us (~18 minutes). */
const MAX_EXPONENT = 30;
const BUCKETS = MAX_EXPONENT * SUB_BUCKETS + 1;

/** Upper bound of a bucket in milliseconds. */
function bucketUpperMs(index: number): number {
  return 2 ** (index / SUB_BUCKETS) / 1000;
}

export class LatencyHistogram {
  private readonly counts = new Float64Array(BUCKETS);
  count = 0;
  private sumMs = 0;
  private maxMs = 0;

  record(ms: number): void {
    const us = Math.max(1, ms * 1000);
    const index = Math.min(BUCKETS - 1, Math.max(0, Math.ceil(Math.log2(us) * SUB_BUCKETS)));
    this.counts[index]++;
    this.count++;
    this.sumMs += ms;
    if (ms > this.maxMs) this.maxMs = ms;
  }

  /** Latency (ms) below which `q` (0..1) of the samples fall; 0 with no samples. */
  percentile(q: number): number {
    if (this.count === 0) return 0;
    const target = Math.max(1, Math.ceil(q * this.count));
    let seen = 0;
    for (let i = 0; i < BUCKETS; i++) {
      seen += this.counts[i];
      if (seen >= target) return Math.min(bucketUpperMs(i), this.maxMs);
    }
    return this.maxMs;
  }

  /** How many samples took at most `ms` (bucket resolution), for Prometheus `le` buckets. */
  countAtMost(ms: number): number {
    let total = 0;
    for (let i = 0; i < BUCKETS && bucketUpperMs(i) <= ms * (1 + 1e-9); i++) total += this.counts[i];
    return total;
  }

  get sum(): number { return this.sumMs; }

  summary(): LatencySummary {
    const round = (value: number) => Math.round(value * 1000) / 1000;
    return {
      count: this.count,
      meanMs: this.count === 0 ? 0 : round(this.sumMs / this.count),
      p50Ms: round(this.percentile(0.5)),
      p95Ms: round(this.percentile(0.95)),
      p99Ms: round(this.percentile(0.99)),
      maxMs: round(this.maxMs)
    };
  }
}

interface OperationRecord {
  errors: number;
  latency: LatencyHistogram;
}

export class Metrics {
  reads = 0;
  writes = 0;
  deletes = 0;
  expiredKeys = 0;
  cacheHits = 0;
  cacheMisses = 0;
  bytesRead = 0;
  bytesWritten = 0;
  ttlCleanupRuns = 0;
  ttlCleanupKeysDeleted = 0;
  errors = 0;
  activeConnections = 0;
  readonly readLatency = new LatencyHistogram();
  readonly writeLatency = new LatencyHistogram();
  readonly operations = new Map<string, OperationRecord>();
  readonly unsupportedCommands = new Map<string, number>();
  readonly rateLimits = new RateLimitActivity();

  private readonly start = Date.now();
  private lastSecond = 0;
  private opsInSecond = 0;
  private opsInLastSecond = 0;

  recordRead(bytes = 0): void {
    this.reads++;
    this.bytesRead += bytes;
    this._tick();
  }

  recordWrite(bytes = 0): void {
    this.writes++;
    this.bytesWritten += bytes;
    this._tick();
  }

  recordDelete(): void {
    this.deletes++;
    this._tick();
  }

  recordCacheHit(): void { this.cacheHits++; }
  recordCacheMiss(): void { this.cacheMisses++; }
  recordExpired(): void { this.expiredKeys++; }
  recordCleanup(keysDeleted: number): void {
    this.ttlCleanupRuns++;
    this.ttlCleanupKeysDeleted += keysDeleted;
  }

  /** Records one completed client-visible operation. */
  recordOperation(name: string, readOnly: boolean, ms: number, failed: boolean): void {
    let record = this.operations.get(name);
    if (!record) this.operations.set(name, record = { errors: 0, latency: new LatencyHistogram() });
    record.latency.record(ms);
    (readOnly ? this.readLatency : this.writeLatency).record(ms);
    if (failed) {
      record.errors++;
      this.errors++;
    }
  }

  recordUnsupportedCommand(name: string): void {
    // Bounded: a client sending random names cannot grow this without limit.
    if (!this.unsupportedCommands.has(name) && this.unsupportedCommands.size >= 256) return;
    this.unsupportedCommands.set(name, (this.unsupportedCommands.get(name) ?? 0) + 1);
  }

  connectionOpened(): void { this.activeConnections++; }
  connectionClosed(): void { this.activeConnections = Math.max(0, this.activeConnections - 1); }

  private _tick(): void {
    const second = Math.floor(Date.now() / 1000);
    if (second !== this.lastSecond) {
      this.opsInLastSecond = second === this.lastSecond + 1 ? this.opsInSecond : 0;
      this.lastSecond = second;
      this.opsInSecond = 0;
    }
    this.opsInSecond++;
  }

  /** Operations in the last complete second (the current second while it is the first). */
  private currentRate(): number {
    const second = Math.floor(Date.now() / 1000);
    if (second === this.lastSecond) return Math.max(this.opsInSecond, this.opsInLastSecond);
    if (second === this.lastSecond + 1) return this.opsInSecond;
    return 0;
  }

  snapshot(activeConnections = this.activeConnections): StatsSnapshot {
    const operations: Record<string, OperationStats> = {};
    for (const [name, record] of [...this.operations].sort(([a], [b]) => a.localeCompare(b))) {
      operations[name] = { ...record.latency.summary(), errors: record.errors };
    }
    return {
      reads: this.reads,
      writes: this.writes,
      deletes: this.deletes,
      expiredKeys: this.expiredKeys,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      operationsPerSecond: this.currentRate(),
      activeConnections,
      bytesRead: this.bytesRead,
      bytesWritten: this.bytesWritten,
      ttlCleanupRuns: this.ttlCleanupRuns,
      ttlCleanupKeysDeleted: this.ttlCleanupKeysDeleted,
      errors: this.errors,
      readLatency: this.readLatency.summary(),
      writeLatency: this.writeLatency.summary(),
      operations,
      uptimeMs: Date.now() - this.start,
      unsupportedCommands: Object.fromEntries([...this.unsupportedCommands].sort(([a], [b]) => a.localeCompare(b))),
      rateLimits: { checks: this.rateLimits.checks, refused: this.rateLimits.refused }
    };
  }
}

/** Latency bucket bounds (seconds) for the Prometheus histograms. */
const PROMETHEUS_BUCKETS_S = [0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

/** Extra gauges included in the Prometheus output. */
export interface PrometheusGauges {
  diskUsageBytes?: number;
  diskFreeBytes?: number;
  cacheEntries?: number;
  cacheBytes?: number;
  cacheEvictions?: number;
  readOnly?: boolean;
}

/** Renders metrics in the Prometheus text exposition format (0.0.4). */
export function renderPrometheus(metrics: Metrics, gauges: PrometheusGauges = {}): string {
  const lines: string[] = [];
  const metric = (name: string, type: "counter" | "gauge" | "histogram", help: string) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
  };
  const counter = (name: string, help: string, value: number) => {
    metric(name, "counter", help);
    lines.push(`${name} ${value}`);
  };
  const gauge = (name: string, help: string, value: number | undefined) => {
    if (value === undefined || !Number.isFinite(value)) return;
    metric(name, "gauge", help);
    lines.push(`${name} ${value}`);
  };

  counter("ssdiskdb_reads_total", "Records read from storage.", metrics.reads);
  counter("ssdiskdb_writes_total", "Records written to storage.", metrics.writes);
  counter("ssdiskdb_deletes_total", "Records deleted.", metrics.deletes);
  counter("ssdiskdb_expired_keys_total", "Records removed because their TTL passed.", metrics.expiredKeys);
  counter("ssdiskdb_cache_hits_total", "Reads answered by the in-memory cache.", metrics.cacheHits);
  counter("ssdiskdb_cache_misses_total", "Cache lookups that went to storage.", metrics.cacheMisses);
  counter("ssdiskdb_read_bytes_total", "Payload bytes read.", metrics.bytesRead);
  counter("ssdiskdb_written_bytes_total", "Encoded bytes written.", metrics.bytesWritten);
  counter("ssdiskdb_ttl_cleanup_runs_total", "Background TTL cleanup passes.", metrics.ttlCleanupRuns);
  counter("ssdiskdb_ttl_cleanup_deleted_total", "Records deleted by the background TTL cleanup.", metrics.ttlCleanupKeysDeleted);
  counter("ssdiskdb_errors_total", "Operations that failed.", metrics.errors);
  gauge("ssdiskdb_active_connections", "Open RESP connections.", metrics.activeConnections);
  const hitTotal = metrics.cacheHits + metrics.cacheMisses;
  gauge("ssdiskdb_cache_hit_ratio", "Cache hits / lookups since start.", hitTotal === 0 ? 0 : metrics.cacheHits / hitTotal);
  gauge("ssdiskdb_cache_entries", "Entries in the in-memory cache.", gauges.cacheEntries);
  gauge("ssdiskdb_cache_bytes", "Approximate bytes held by the in-memory cache.", gauges.cacheBytes);
  if (gauges.cacheEvictions !== undefined) counter("ssdiskdb_cache_evictions_total", "Cache entries evicted.", gauges.cacheEvictions);
  gauge("ssdiskdb_disk_usage_bytes", "Bytes used by the database folder.", gauges.diskUsageBytes);
  gauge("ssdiskdb_disk_free_bytes", "Free bytes on the database volume.", gauges.diskFreeBytes);
  if (gauges.readOnly !== undefined) gauge("ssdiskdb_read_only", "1 when the database rejects writes.", gauges.readOnly ? 1 : 0);

  metric("ssdiskdb_operation_duration_seconds", "histogram", "Operation latency.");
  for (const [name, record] of metrics.operations) {
    const label = `operation="${escapeLabel(name)}"`;
    for (const bound of PROMETHEUS_BUCKETS_S) {
      lines.push(`ssdiskdb_operation_duration_seconds_bucket{${label},le="${bound}"} ${record.latency.countAtMost(bound * 1000)}`);
    }
    lines.push(`ssdiskdb_operation_duration_seconds_bucket{${label},le="+Inf"} ${record.latency.count}`);
    lines.push(`ssdiskdb_operation_duration_seconds_sum{${label}} ${record.latency.sum / 1000}`);
    lines.push(`ssdiskdb_operation_duration_seconds_count{${label}} ${record.latency.count}`);
  }
  metric("ssdiskdb_resp_unsupported_commands_total", "counter", "Redis commands received over RESP that SSDiskDB does not implement.");
  for (const [name, count] of metrics.unsupportedCommands) lines.push(`ssdiskdb_resp_unsupported_commands_total{command="${escapeLabel(name)}"} ${count}`);
  metric("ssdiskdb_operation_errors_total", "counter", "Failed operations by name.");
  for (const [name, record] of metrics.operations) {
    lines.push(`ssdiskdb_operation_errors_total{operation="${escapeLabel(name)}"} ${record.errors}`);
  }
  return `${lines.join("\n")}\n`;
}
