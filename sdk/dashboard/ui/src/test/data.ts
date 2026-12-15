import type { BackupOverview, KeyEntry, StorageReport } from "../api";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

export function keyRow(type: string, key: string, rawKey: string, more: Partial<KeyEntry> = {}): KeyEntry {
  return { type, server: "Local", key, name: "", fullName: more.name ? `${more.name}:${key}` : key, rawKey, value: "v", expiresAt: null, ...more };
}

export const storageReport: StorageReport = {
  usage: {
    exact: true, keys: 3, records: 5, logicalBytes: 5 * MB, indexBytes: 2048,
    types: { zset: { keys: 1, records: 3, bytes: 1024 }, string: { keys: 2, records: 2, bytes: 4 * MB } },
    namespaces: { "web-1": { keys: 1, records: 1, bytes: 1024 }, Local: { keys: 2, records: 4, bytes: 4 * MB } },
    largest: [{ key: "report", namespace: "Local", type: "string", records: 1, bytes: 4 * MB }],
    expiry: { withinHour: 1, withinDay: 0, withinWeek: 2, later: 0, never: 2 },
    disk: { totalBytes: 3 * MB, dataBytes: 2 * MB, logBytes: MB, configBytes: 0, otherBytes: 0 }
  },
  health: {
    status: "ok",
    checks: { storage: { ok: true, latencyMs: 0.2 }, disk: { ok: true, freeBytes: 5 * GB, totalBytes: 100 * GB, minFreeBytes: 1024 }, ttl: { ok: true }, writable: { ok: true } }
  },
  storagePath: "/data/ssdiskdb",
  disk: { usageBytes: 3 * MB, freeBytes: 5 * GB, totalBytes: 100 * GB },
  durability: "async", readOnly: false, uptimeMs: 3_600_000,
  cache: { enabled: true, policy: "lru", admission: "always", entries: 10, bytes: 2048, maxEntries: 1000, maxBytes: null, evictions: 4, negativeEntries: 0 },
  leveldb: { approximateMemoryUsage: 4096, filesPerLevel: [1, 2, 0] }
};

export const backupOverview: BackupOverview = {
  directory: "/data/backups",
  backups: [
    { name: "ssdiskdb-20261215.ssdbak", bytes: 2048, createdAt: "2026-12-15T10:00:00.000Z", records: 12, encrypted: false, places: ["local", "remote"] },
    { name: "auto-20261214.ssdbak", bytes: 1024, createdAt: "2026-12-14T10:00:00.000Z", records: 9, encrypted: true, places: ["local"] },
    { name: "auto-20261213.ssdbak", bytes: 1024, createdAt: "2026-12-13T10:00:00.000Z", places: ["remote"] }
  ],
  schedule: { enabled: true, intervalMinutes: 1440, keep: 7, upload: true, encrypted: false },
  storage: { endpoint: "https://abc123.r2.cloudflarestorage.com", region: "auto", bucket: "my-backups", prefix: "prod", accessKeyId: "AKID" }
};
