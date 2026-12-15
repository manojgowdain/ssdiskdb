/**
 * Storage usage: what is taking up space in a database folder, and when it
 * will expire.
 *
 * Two different measurements, kept apart on purpose:
 *   - `disk` is what the files really occupy (compressed, plus data that was
 *     deleted or overwritten and waits for compaction).
 *   - `logicalBytes` sums the stored keys and values before compression, so
 *     types, namespaces and keys can be compared with each other.
 */
import fs from "node:fs";
import path from "node:path";
import { Buffer } from "node:buffer";
import type { Level } from "level";
import { decodeRecord } from "./codec.ts";
import { isDerivedKey, KIND_TYPE_NAMES, parseStorageKey, splitNamespace } from "./keys.ts";

export interface UsageOptions {
  /** Stop after this many stored records (default 200,000); the report then has `exact: false`. */
  maxRecords?: number;
  /** How many of the largest keys to list (default 10). */
  top?: number;
}

export interface UsageGroup { keys: number; records: number; bytes: number }

export interface UsageKey { key: string; namespace: string; type: string; records: number; bytes: number }

export interface ExpiryBuckets {
  withinHour: number;
  withinDay: number;
  withinWeek: number;
  later: number;
  never: number;
}

export interface UsageReport {
  /** False when counting stopped at `maxRecords`: every number below is then a lower bound. */
  exact: boolean;
  keys: number;
  records: number;
  logicalBytes: number;
  /** Bytes of derived rows: the expiry index and the sorted-set score index. */
  indexBytes: number;
  types: Record<string, UsageGroup>;
  namespaces: Record<string, UsageGroup>;
  largest: UsageKey[];
  /** Stored records (a hash field and a sorted-set member count separately) by time left. */
  expiry: ExpiryBuckets;
  disk: { totalBytes: number; dataBytes: number; logBytes: number; configBytes: number; otherBytes: number };
}

const HOUR = 3_600_000;

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive integer`);
  return value;
}

async function diskFiles(directory: string | undefined): Promise<UsageReport["disk"]> {
  const disk = { totalBytes: 0, dataBytes: 0, logBytes: 0, configBytes: 0, otherBytes: 0 };
  if (!directory) return disk;
  for (const name of await fs.promises.readdir(directory)) {
    let size: number;
    try {
      const stat = await fs.promises.stat(path.join(directory, name));
      if (!stat.isFile()) continue;
      size = stat.size;
    } catch {
      continue; // Removed by a compaction while we were looking.
    }
    disk.totalBytes += size;
    if (/\.(ldb|sst)$/.test(name)) disk.dataBytes += size;
    else if (/\.log$/.test(name)) disk.logBytes += size;
    else if (/\.(db|sqlite3?)(-wal|-shm|-journal)?$/.test(name)) disk.configBytes += size;
    else disk.otherBytes += size;
  }
  return disk;
}

export async function analyzeUsage(db: Level<any, any>, directory: string | undefined, options: UsageOptions = {}): Promise<UsageReport> {
  const maxRecords = positiveInteger(options?.maxRecords, 200_000, "maxRecords");
  const top = positiveInteger(options?.top, 10, "top");
  const groups = new Map<string, UsageKey>();
  const expiry: ExpiryBuckets = { withinHour: 0, withinDay: 0, withinWeek: 0, later: 0, never: 0 };
  const now = Date.now();
  let records = 0;
  let logicalBytes = 0;
  let indexBytes = 0;
  let exact = true;

  for await (const [rawKey, rawValue] of db.iterator({ keys: true, values: true, valueEncoding: "buffer" } as any)) {
    const key = String(rawKey);
    if (key.startsWith("config:")) continue;
    const value = Buffer.isBuffer(rawValue) ? rawValue : Buffer.from(String(rawValue));
    const size = Buffer.byteLength(key) + value.length;
    if (isDerivedKey(key)) {
      indexBytes += size;
      continue;
    }
    const parsed = parseStorageKey(key);
    if (!parsed) continue;
    const { expiresAt } = decodeRecord(value);
    if (expiresAt !== undefined && expiresAt <= now) continue;
    if (records >= maxRecords) {
      exact = false;
      break;
    }
    records++;
    logicalBytes += size;
    if (expiresAt === undefined) expiry.never++;
    else if (expiresAt - now <= HOUR) expiry.withinHour++;
    else if (expiresAt - now <= 24 * HOUR) expiry.withinDay++;
    else if (expiresAt - now <= 7 * 24 * HOUR) expiry.withinWeek++;
    else expiry.later++;

    const id = `${parsed.kind}:${parsed.name}`;
    const group = groups.get(id);
    if (group) {
      group.records++;
      group.bytes += size;
    } else {
      const { server, key: name } = splitNamespace(parsed.name);
      groups.set(id, { key: name, namespace: server, type: KIND_TYPE_NAMES[parsed.kind], records: 1, bytes: size });
    }
  }

  const types = new Map<string, UsageGroup>();
  const namespaces = new Map<string, UsageGroup>();
  const add = (target: Map<string, UsageGroup>, name: string, group: UsageKey) => {
    const total = target.get(name) ?? { keys: 0, records: 0, bytes: 0 };
    total.keys++;
    total.records += group.records;
    total.bytes += group.bytes;
    target.set(name, total);
  };
  for (const group of groups.values()) {
    add(types, group.type, group);
    add(namespaces, group.namespace, group);
  }
  const largest = [...groups.values()].sort((a, b) => b.bytes - a.bytes || a.key.localeCompare(b.key)).slice(0, top);
  return {
    exact,
    keys: groups.size,
    records,
    logicalBytes,
    indexBytes,
    types: Object.fromEntries(types),
    namespaces: Object.fromEntries(namespaces),
    largest,
    expiry,
    disk: await diskFiles(directory)
  };
}
