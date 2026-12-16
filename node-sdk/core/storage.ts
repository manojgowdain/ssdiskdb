/**
 * Storage-engine runtime settings: write durability, LevelDB tuning, read-only
 * mode and disk statistics.
 *
 * Durability guarantees (see docs "Storage and durability"):
 *   - durability "async" (default): a write is acknowledged once LevelDB has
 *     appended it to its write-ahead log with write(2). It survives a crash of
 *     the Node.js process, but an operating-system crash or power loss can lose
 *     the most recent writes (those still in the OS page cache).
 *   - durability "sync": every write is also fsync'ed before it is
 *     acknowledged. It survives OS crashes and power loss, provided the disk
 *     honours flush requests. Writes are much slower.
 * In both modes a write batch is all-or-nothing after recovery.
 */
import fs from "node:fs";
import path from "node:path";
import type { Level } from "level";

export type Durability = "async" | "sync";

export interface StorageOptions {
  /** "async" (default) or "sync" (fsync every write). */
  durability?: Durability;
  /** Start in read-only mode: every client write is rejected. */
  readOnly?: boolean;
  /** health() reports "degraded" when the volume has less free space than this (default 256 MiB). */
  minFreeBytes?: number;
  /** LevelDB block cache size in bytes (LevelDB default 8 MiB). */
  cacheSize?: number;
  /** LevelDB memtable size in bytes before it is flushed to a table file (default 4 MiB). */
  writeBufferSize?: number;
  /** LevelDB block size in bytes (default 4 KiB). */
  blockSize?: number;
  /** Maximum open table files (default 1000). */
  maxOpenFiles?: number;
  /** Target table file size in bytes (default 2 MiB). */
  maxFileSize?: number;
  /** Snappy-compress table blocks (default true). */
  compression?: boolean;
}

const LEVEL_TUNING_KEYS = ["cacheSize", "writeBufferSize", "blockSize", "maxOpenFiles", "maxFileSize", "compression"] as const;

export const DEFAULT_MIN_FREE_BYTES = 256 * 1024 * 1024;

/** Validates storage options; returns the LevelDB constructor options they imply. */
export function levelOpenOptions(options: StorageOptions = {}): Record<string, unknown> {
  if (options.durability !== undefined && options.durability !== "async" && options.durability !== "sync") {
    throw new RangeError("storage.durability must be 'async' or 'sync'");
  }
  const result: Record<string, unknown> = {};
  for (const key of LEVEL_TUNING_KEYS) {
    const value = options[key];
    if (value === undefined) continue;
    if (key === "compression") {
      if (typeof value !== "boolean") throw new TypeError("storage.compression must be a boolean");
    } else if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`storage.${key} must be a positive integer`);
    }
    result[key] = value;
  }
  if (options.minFreeBytes !== undefined && (!Number.isSafeInteger(options.minFreeBytes) || options.minFreeBytes < 0)) {
    throw new RangeError("storage.minFreeBytes must be a non-negative integer");
  }
  return result;
}

/**
 * Wraps a LevelDB handle so every write (put, del, array batch and chained
 * batch) carries `{ sync: true }`. With durability "async" the handle is
 * returned unchanged.
 */
export function withDurability<T extends Level<string, string>>(db: T, durability: Durability = "async"): T {
  if (durability !== "sync") return db;
  return new Proxy(db, {
    get(target, property) {
      if (property === "put") return (key: any, value: any, options?: any) => target.put(key, value, { ...options, sync: true });
      if (property === "del") return (key: any, options?: any) => target.del(key, { ...options, sync: true });
      if (property === "batch") {
        return (operations?: any, options?: any) => {
          if (operations !== undefined) return (target as any).batch(operations, { ...options, sync: true });
          const chained: any = target.batch();
          const write = chained.write.bind(chained);
          chained.write = (writeOptions?: any) => write({ ...writeOptions, sync: true });
          return chained;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  }) as T;
}

/** Thrown for a write while the database is read-only or under maintenance. */
export class ReadOnlyError extends Error {
  readonly code = "READONLY";
  constructor(reason = "the database is in read-only mode") {
    super(`READONLY Write rejected: ${reason}`);
    this.name = "ReadOnlyError";
  }
}

/** Total size in bytes of the files under `directory`. */
export async function directorySize(directory: string): Promise<number> {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(directory, { withFileTypes: true });
  } catch (error: any) {
    if (error?.code === "ENOENT") return 0;
    throw error;
  }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    try {
      if (entry.isDirectory()) total += await directorySize(full);
      else if (entry.isFile()) total += (await fs.promises.stat(full)).size;
    } catch {
      // A file removed during the walk (LevelDB compaction) is simply skipped.
    }
  }
  return total;
}

export interface VolumeStats {
  freeBytes: number;
  totalBytes: number;
}

/** Free and total bytes of the volume holding `directory`, if the runtime can tell. */
export async function volumeStats(directory: string): Promise<VolumeStats | undefined> {
  const statfs = (fs.promises as any).statfs as ((target: string) => Promise<{ bavail: number | bigint; blocks: number | bigint; bsize: number | bigint }>) | undefined;
  if (!statfs) return undefined;
  try {
    const stats = await statfs(directory);
    return {
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
      totalBytes: Number(stats.blocks) * Number(stats.bsize)
    };
  } catch {
    return undefined;
  }
}
