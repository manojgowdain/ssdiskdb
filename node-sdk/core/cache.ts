/**
 * Bounded in-memory record cache.
 *
 * Stores encoded payloads keyed by their storage key, with the record's
 * expiresAt so the cache never returns an expired entry. LevelDB stays the
 * source of truth: every write path invalidates the key it touched while it
 * holds that key's lock, and correctness never depends on the cache.
 *
 * Bounds: `maxEntries` and (optionally) `maxBytes`. When either is exceeded
 * an entry is evicted by the configured policy:
 *   - "lru": least recently used.
 *   - "lfu": least frequently used, oldest first among equal counts.
 *
 * Optional behaviour:
 *   - negativeTtl: remember "this key does not exist" for that many ms.
 *   - admission "second-hit": a key is cached only on its second miss within
 *     the doorkeeper window, so one-off scans do not flush hot entries.
 */

export interface CacheEntry {
  value: any;
  expiresAt?: number;
  /** A remembered miss (negative caching). */
  negative?: boolean;
}

export type CachePolicy = "lru" | "lfu";
export type CacheAdmission = "always" | "second-hit";

export interface CacheOptions {
  enabled?: boolean;
  /** Maximum entries (default 10 000). */
  maxEntries?: number;
  /** Maximum approximate bytes held (default: no byte bound). */
  maxBytes?: number;
  /** Upper bound on how long an entry may stay cached, in ms (default: until the record expires). */
  ttl?: number;
  /** Eviction policy (default "lru"). */
  policy?: CachePolicy;
  /** Cache misses for this many ms (default 0: off). */
  negativeTtl?: number;
  /** Admission policy (default "always"). */
  admission?: CacheAdmission;
}

export interface CacheStats {
  enabled: boolean;
  policy: CachePolicy;
  admission: CacheAdmission;
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number | null;
  evictions: number;
  negativeEntries: number;
}

interface Slot extends CacheEntry {
  size: number;
  frequency: number;
}

/** Fixed per-entry overhead estimate (Map slot, object header, fields). */
const ENTRY_OVERHEAD = 96;

function sizeOf(key: string, entry: CacheEntry): number {
  const value = entry.value;
  const valueSize = value == null ? 0
    : typeof value === "string" ? value.length * 2
    : typeof value.byteLength === "number" ? value.byteLength
    : 64;
  return ENTRY_OVERHEAD + key.length * 2 + valueSize;
}

export class RecordCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly defaultTtl: number;
  private readonly negativeTtl: number;
  readonly policy: CachePolicy;
  readonly admission: CacheAdmission;
  private enabled: boolean;
  private map = new Map<string, Slot>();
  /** LFU only: frequency -> keys at that frequency, oldest first. */
  private buckets = new Map<number, Set<string>>();
  private doorkeeper = new Set<string>();
  private totalBytes = 0;
  private negativeCount = 0;
  evictions = 0;

  constructor(options: CacheOptions = {}) {
    const policy = options.policy ?? "lru";
    if (policy !== "lru" && policy !== "lfu") throw new RangeError("cache.policy must be 'lru' or 'lfu'");
    const admission = options.admission ?? "always";
    if (admission !== "always" && admission !== "second-hit") throw new RangeError("cache.admission must be 'always' or 'second-hit'");
    for (const [name, value] of Object.entries({ maxEntries: options.maxEntries, maxBytes: options.maxBytes, ttl: options.ttl, negativeTtl: options.negativeTtl })) {
      if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
        throw new RangeError(`cache.${name} must be a non-negative number`);
      }
    }
    this.enabled = options.enabled !== false;
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 10_000));
    this.maxBytes = Math.floor(options.maxBytes ?? 0);
    this.defaultTtl = options.ttl ?? 0;
    this.negativeTtl = options.negativeTtl ?? 0;
    this.policy = policy;
    this.admission = admission;
  }

  setEnabled(value: boolean): void {
    this.enabled = value;
    if (!value) this.clear();
  }

  get isEnabled(): boolean { return this.enabled; }
  get negativeCaching(): boolean { return this.enabled && this.negativeTtl > 0; }
  get size(): number { return this.map.size; }
  get bytes(): number { return this.totalBytes; }

  get(key: string): CacheEntry | undefined {
    if (!this.enabled) return undefined;
    const slot = this.map.get(key);
    if (!slot) return undefined;
    if (slot.expiresAt !== undefined && slot.expiresAt <= Date.now()) {
      this.invalidate(key);
      return undefined;
    }
    this.touch(key, slot);
    return slot;
  }

  /** Caches a value. Returns false when it was not admitted; `force` skips the admission policy (warm-up). */
  set(key: string, entry: CacheEntry, force = false): boolean {
    if (!this.enabled) return false;
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) return false;
    if (!force && !this.map.has(key) && !this.admit(key)) return false;
    const expiresAt = this.defaultTtl > 0
      ? Math.min(entry.expiresAt ?? Number.POSITIVE_INFINITY, Date.now() + this.defaultTtl)
      : entry.expiresAt;
    const previous = this.map.get(key);
    if (previous) this.remove(key, previous);
    const slot: Slot = { value: entry.value, expiresAt, negative: entry.negative, size: sizeOf(key, entry), frequency: previous?.frequency ?? 0 };
    if (this.maxBytes > 0 && slot.size > this.maxBytes) return false;
    this.insert(key, slot);
    this.evict();
    return this.map.has(key);
  }

  /** Remembers that `key` does not exist (no-op unless negativeTtl is set). */
  setNegative(key: string): void {
    if (!this.negativeCaching) return;
    this.set(key, { value: null, negative: true, expiresAt: Date.now() + this.negativeTtl });
  }

  invalidate(key: string): void {
    this.doorkeeper.delete(key);
    const slot = this.map.get(key);
    if (slot) this.remove(key, slot);
  }

  /** Removes every entry whose key starts with `prefix`; returns how many. */
  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const [key, slot] of [...this.map]) {
      if (key.startsWith(prefix)) {
        this.remove(key, slot);
        removed++;
      }
    }
    for (const key of [...this.doorkeeper]) if (key.startsWith(prefix)) this.doorkeeper.delete(key);
    return removed;
  }

  clear(): void {
    this.map.clear();
    this.buckets.clear();
    this.doorkeeper.clear();
    this.totalBytes = 0;
    this.negativeCount = 0;
  }

  stats(): CacheStats {
    return {
      enabled: this.enabled,
      policy: this.policy,
      admission: this.admission,
      entries: this.map.size,
      bytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes > 0 ? this.maxBytes : null,
      evictions: this.evictions,
      negativeEntries: this.negativeCount
    };
  }

  private admit(key: string): boolean {
    if (this.admission === "always") return true;
    if (this.doorkeeper.delete(key)) return true;
    this.doorkeeper.add(key);
    // Bound the doorkeeper: forget the oldest half once it grows past the cache size.
    if (this.doorkeeper.size > this.maxEntries) {
      let drop = Math.floor(this.doorkeeper.size / 2);
      for (const old of this.doorkeeper) {
        if (drop-- <= 0) break;
        this.doorkeeper.delete(old);
      }
    }
    return false;
  }

  private insert(key: string, slot: Slot): void {
    this.map.set(key, slot);
    this.totalBytes += slot.size;
    if (slot.negative) this.negativeCount++;
    if (this.policy === "lfu") {
      slot.frequency = Math.max(1, slot.frequency);
      this.bucket(slot.frequency).add(key);
    }
  }

  private remove(key: string, slot: Slot): void {
    this.map.delete(key);
    this.totalBytes -= slot.size;
    if (slot.negative) this.negativeCount--;
    if (this.policy === "lfu") {
      const bucket = this.buckets.get(slot.frequency);
      bucket?.delete(key);
      if (bucket && bucket.size === 0) this.buckets.delete(slot.frequency);
    }
  }

  private touch(key: string, slot: Slot): void {
    if (this.policy === "lru") {
      this.map.delete(key);
      this.map.set(key, slot);
      return;
    }
    const bucket = this.buckets.get(slot.frequency);
    bucket?.delete(key);
    if (bucket && bucket.size === 0) this.buckets.delete(slot.frequency);
    slot.frequency = Math.min(slot.frequency + 1, 1 << 20);
    this.bucket(slot.frequency).add(key);
  }

  private bucket(frequency: number): Set<string> {
    let bucket = this.buckets.get(frequency);
    if (!bucket) this.buckets.set(frequency, bucket = new Set());
    return bucket;
  }

  private victim(): string | undefined {
    if (this.policy === "lru") return this.map.keys().next().value;
    let lowest = Number.POSITIVE_INFINITY;
    for (const frequency of this.buckets.keys()) if (frequency < lowest) lowest = frequency;
    return this.buckets.get(lowest)?.values().next().value;
  }

  private evict(): void {
    while (this.map.size > this.maxEntries || (this.maxBytes > 0 && this.totalBytes > this.maxBytes)) {
      const key = this.victim();
      if (key === undefined) break;
      const slot = this.map.get(key);
      if (!slot) break;
      this.remove(key, slot);
      this.evictions++;
    }
  }
}

/** @deprecated Use RecordCache. Kept so code importing LRUCache keeps working. */
export const LRUCache = RecordCache;
export type LRUCache = RecordCache;
