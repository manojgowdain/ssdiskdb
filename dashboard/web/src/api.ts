import { noteServerTime } from "./time";
import { fromWire } from "./wire";
import type { ConnectionInfo, ConnectionSettings } from "./snippets";

export type Role = "admin" | "senior" | "junior";

export interface Session {
  setupRequired: boolean;
  authenticated: boolean;
  username?: string;
  role?: Role;
  /** Signed in with a connection URI, or a `start --remote` console: no server/account management. */
  remote?: boolean;
  connection?: string;
  version?: string;
}

export interface KeyEntry {
  type: string;
  server: string;
  key: string;
  name: string;
  fullName: string;
  rawKey: string;
  value: unknown;
  /** When this row expires (ms since 1970). Null or absent: never, or the connection doesn't say. */
  expiresAt?: number | null;
}

/** With `page` in the query: `total` keys match, exactly or (exact false) at least. */
export interface KeyPage { entries: KeyEntry[]; cursor: string | null; page?: number; pageSize?: number; total?: number; exact?: boolean }

export interface KeyQuery { search?: string; type?: string; namespace?: string; cursor?: string | null; limit?: number; page?: number }

export interface Operation {
  name: string;
  category: string;
  readOnly: boolean;
  requiresConfirmation?: boolean;
  adminOnly?: boolean;
  exampleArgs: unknown[];
}

export interface AllowedServer {
  address: string;
  status: "Online" | "Offline" | "Blocked";
  blocked: boolean;
  apiKey: string;
  lastHeartbeat: string;
  /** What the key may do (step 13.2); null: full access to its namespace. */
  scopes?: Scopes | null;
}

export type Permission = "read" | "write" | "publish" | "subscribe";
/** Request limit (step 13.4): at most `limit` requests per `period` ms, bursts up to `burst`. */
export interface Rate { limit: number; period: number; burst?: number }
export interface Scopes { permissions?: Permission[]; keys?: string[]; rate?: Rate }

export interface Subaccount { username: string; role: "junior" | "senior"; createdAt: string }

/** One change made through the dashboard (audit_log, step 13.5). */
export interface AuditEntry { id: number; at: string; actor: string; role: string; action: string; target: string; detail: string; remoteAddr: string }
export interface AuditPage { entries: AuditEntry[]; next: number | null }

export type Stats = Record<string, number>;

/** stats().rateLimits: rateLimit() calls since the server started, and how many were refused. */
export interface RateLimitTotals { checks: number; refused: number }

/** Reads the one counter group that is not a number; absent from servers before rate limiting (and over gRPC). */
export function rateLimitTotals(stats: Stats): RateLimitTotals | undefined {
  const totals = (stats as unknown as { rateLimits?: RateLimitTotals }).rateLimits;
  return totals && typeof totals.checks === "number" ? totals : undefined;
}

/** GET /api/ratelimits: the totals and the most refused keys (local database only). */
export interface RateLimitActivity extends RateLimitTotals {
  topRefused: Array<{ namespace: string; key: string; refused: number }>;
}

/** A channel with at least one exact subscriber (pattern subscriptions aren't listed). */
export interface PubSubChannel { channel: string; subscribers: number }

/** One message from the live event stream. */
export interface PubSubMessage { channel: string; message: string; at: number }

/** Distinct keys by type and by namespace; `exact` is false when counting stopped early. */
export interface KeyOverview { total: number; exact: boolean; types: Record<string, number>; namespaces: Record<string, number> }

/** `ttl` is in milliseconds. Saving a string, hash field or JSON document without one removes its expiry. */
export type NewKey = { ttl?: number } & (
  | { type: "string" | "json"; key: string; value: unknown }
  | { type: "hash"; name: string; key: string; value: unknown }
  | { type: "zset"; name: string; key: string; score: number }
  | { type: "list" | "set"; key: string; value: unknown[] }
);

export interface UsageGroup { keys: number; records: number; bytes: number }

/** What takes up space. With `exact: false` counting stopped early and every number is a lower bound. */
export interface UsageReport {
  exact: boolean;
  keys: number;
  records: number;
  /** Keys and values before compression. */
  logicalBytes: number;
  indexBytes: number;
  types: Record<string, UsageGroup>;
  namespaces: Record<string, UsageGroup>;
  largest: Array<{ key: string; namespace: string; type: string; records: number; bytes: number }>;
  expiry: { withinHour: number; withinDay: number; withinWeek: number; later: number; never: number };
  /** What the files occupy: compressed, and including data that waits for compaction. */
  disk: { totalBytes: number; dataBytes: number; logBytes: number; configBytes: number; otherBytes: number };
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

export interface CacheStats {
  enabled: boolean;
  policy: string;
  admission: string;
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number | null;
  evictions: number;
  negativeEntries: number;
}

export interface StorageReport {
  usage: UsageReport;
  health: HealthReport;
  /** Only sent to the admin. */
  storagePath?: string;
  disk: { usageBytes?: number; freeBytes?: number; totalBytes?: number };
  durability: string;
  readOnly: boolean;
  uptimeMs: number;
  cache: CacheStats;
  leveldb: { approximateMemoryUsage?: number; filesPerLevel?: number[] };
}

export interface IntegrityReport {
  ok: boolean;
  scannedKeys: number;
  records: number;
  expiredPending: number;
  corrupt: string[];
  corruptCount: number;
  staleTtlRows: number;
  missingTtlRows: number;
  orphanIndexRows: number;
  missingIndexRows: number;
  unknownKeys: number;
  repaired: number;
  engineError?: string;
}

export type MaintenanceAction =
  | { action: "compact" | "clear-cache" }
  | { action: "check"; repair?: boolean }
  | { action: "readonly"; readOnly: boolean };

export type BackupPlace = "local" | "remote";

export interface BackupItem {
  name: string;
  bytes: number;
  createdAt?: string;
  /** Records, encryption and errors are only known for files on the server. */
  records?: number;
  encrypted?: boolean;
  error?: string;
  places: BackupPlace[];
}

export interface BackupSchedule { enabled: boolean; intervalMinutes: number; keep: number; upload: boolean }

export interface BackupStorage { endpoint: string; region: string; bucket: string; prefix?: string; accessKeyId: string }

export interface BackupOverview {
  directory: string;
  backups: BackupItem[];
  schedule: BackupSchedule & { encrypted: boolean; lastRunAt?: string; nextRunAt?: string; lastError?: string };
  storage?: BackupStorage;
  storageError?: string;
  /** What is running right now, if anything. */
  busy?: string;
}

export type BackupAction =
  | { action: "create"; passphrase?: string; upload?: boolean }
  | { action: "upload" | "fetch"; name: string }
  | { action: "delete"; name: string; place: BackupPlace }
  | { action: "connect"; storage: BackupStorage & { secretAccessKey: string } }
  | { action: "disconnect" }
  | { action: "schedule"; schedule: BackupSchedule };

export interface RestoreRequest { name: string; mode: "replace" | "merge"; passphrase?: string }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown; file?: Blob } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.file ? { "Content-Type": "application/octet-stream" } : init.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init.file ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
  });
  noteServerTime(response.headers.get("Date"));
  const text = await response.text();
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : undefined; } catch { /* plain-text reply */ }
  if (!response.ok) {
    const message = typeof data === "object" && data && "error" in data ? String((data as { error: unknown }).error) : String(text || response.statusText);
    throw new ApiError(message, response.status);
  }
  return data as T;
}

export const api = {
  session: () => request<Session>("/api/session"),
  setup: (token: string, username: string, password: string) =>
    request<{ username: string; role: Role }>("/api/setup", { method: "POST", body: { token, username, password } }),
  login: (username: string, password: string) =>
    request<{ username: string; role: Role }>("/api/login", { method: "POST", body: { type: "local", username, password } }),
  loginWithUri: (connectionUri: string) =>
    request<{ username: string; role: Role }>("/api/login", { method: "POST", body: { type: "remote", connectionUri } }),
  logout: () => request<{ status: string }>("/api/logout", { method: "POST" }),

  stats: () => request<Stats>("/api/stats"),
  rateLimits: () => request<RateLimitActivity>("/api/ratelimits"),
  overview: () => request<KeyOverview>("/api/overview"),
  pubsubChannels: () => request<PubSubChannel[]>("/api/pubsub/channels"),
  publish: (channel: string, message: string) =>
    request<{ receivers: number }>("/api/pubsub/publish", { method: "POST", body: { channel, message } }),
  /** The URL of the live stream of messages whose channel matches `pattern`. */
  pubsubEventsUrl: (pattern: string) => `/api/pubsub/events?pattern=${encodeURIComponent(pattern)}`,
  keys: (query: KeyQuery) => {
    const params = new URLSearchParams({ limit: String(query.limit ?? 50) });
    if (query.search) params.set("search", query.search);
    if (query.type) params.set("type", query.type);
    if (query.namespace) params.set("namespace", query.namespace);
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.page) params.set("page", String(query.page));
    return request<KeyPage>(`/api/keys?${params}`);
  },
  saveKey: (entry: NewKey) => request<string>("/api/keys", { method: "POST", body: entry }),
  deleteKey: (rawKey: string) => request<string>("/api/keys", { method: "DELETE", body: { key: rawKey } }),
  /** Sets the expiry of the whole key: every field of a hash, every member of a sorted set. Null: never expire. */
  setTtl: (rawKey: string, ttl: number | null) => request<{ ttl: number }>("/api/keys/ttl", { method: "POST", body: { key: rawKey, ttl } }),
  flush: () => request<string>("/api/flush", { method: "POST" }),

  storage: (fresh = false) => request<StorageReport>(fresh ? "/api/storage?fresh=1" : "/api/storage"),
  maintenance: async <T = unknown>(action: MaintenanceAction) =>
    (await request<{ result: T }>("/api/maintenance", { method: "POST", body: action })).result,

  backups: () => request<BackupOverview>("/api/backups"),
  runBackup: async <T = unknown>(action: BackupAction) =>
    (await request<{ result?: T } | undefined>("/api/backups", { method: "POST", body: action }))?.result,
  restoreBackup: async (restore: RestoreRequest) =>
    (await request<{ result: { restored: number; skippedExpired: number; safetyBackup: string } }>("/api/backups", { method: "POST", body: { action: "restore", ...restore } })).result,
  backupFileUrl: (name: string, place: BackupPlace) => `/api/backups/file?name=${encodeURIComponent(name)}&place=${place}`,
  addBackupFile: (file: File) => request<unknown>(`/api/backups/file?name=${encodeURIComponent(file.name)}`, { method: "POST", file }),

  operations: () => request<Operation[]>("/api/operations"),
  runOperation: async (method: string, args: unknown[], confirmed: boolean) => {
    const reply = await request<{ result: unknown }>("/api/operations", { method: "POST", body: { method, args, confirmed, wire: 2 } });
    return fromWire(reply.result);
  },

  connection: () => request<ConnectionInfo>("/api/connection"),
  saveConnection: (settings: ConnectionSettings) => request<ConnectionInfo>("/api/connection", { method: "PUT", body: settings }),
  uploadCertificate: (cert: string, key: string) => request<ConnectionInfo>("/api/connection/tls", { method: "POST", body: { cert, key } }),
  removeCertificate: () => request<ConnectionInfo>("/api/connection/tls", { method: "DELETE" }),

  servers: () => request<AllowedServer[]>("/api/servers"),
  /** With a generated key, an admin gets { apiKey }: the only time it is shown when the engine stores hashes. */
  addServer: (address: string, apiKey?: string) =>
    request<string | { apiKey: string }>("/api/servers", { method: "POST", body: apiKey ? { address, apiKey } : { address } }),
  removeServer: (address: string) => request<string>("/api/servers", { method: "DELETE", body: { address } }),
  toggleServer: (address: string) => request<string>("/api/servers/toggle-block", { method: "POST", body: { address } }),
  /** null: full access. */
  setScopes: (address: string, scopes: Scopes | null) => request<string>("/api/servers/scopes", { method: "POST", body: { address, scopes } }),
  reissueKey: (address: string) => request<{ apiKey: string }>("/api/servers/reissue-key", { method: "POST", body: { address } }),

  /** Newest first; `before` is the `next` of the previous page. */
  audit: (filter: { actor?: string; action?: string; before?: number; limit?: number } = {}) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filter)) if (value !== undefined && value !== "") query.set(name, String(value));
    const text = query.toString();
    return request<AuditPage>(`/api/audit${text ? `?${text}` : ""}`);
  },
  subaccounts: () => request<Subaccount[]>("/api/subaccounts"),
  createSubaccount: (username: string, password: string, role: "junior" | "senior", adminPassword: string) =>
    request<string>("/api/subaccounts", { method: "POST", body: { username, password, role, adminPassword } }),
  deleteSubaccount: (username: string, adminPassword: string) =>
    request<string>("/api/subaccounts", { method: "DELETE", body: { username, adminPassword } })
};

