import { fromWire } from "./wire";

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
}

export interface Subaccount { username: string; role: "junior" | "senior"; createdAt: string }

export type Stats = Record<string, number>;

/** Distinct keys by type and by namespace; `exact` is false when counting stopped early. */
/** A channel with at least one exact subscriber (pattern subscriptions aren't listed). */
export interface PubSubChannel { channel: string; subscribers: number }

/** One message from the live event stream. */
export interface PubSubMessage { channel: string; message: string; at: number }

export interface KeyOverview { total: number; exact: boolean; types: Record<string, number>; namespaces: Record<string, number> }

export type NewKey =
  | { type: "string"; key: string; value: unknown }
  | { type: "hash"; name: string; key: string; value: unknown }
  | { type: "zset"; name: string; key: string; score: number };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body)
  });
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
  flush: () => request<string>("/api/flush", { method: "POST" }),

  operations: () => request<Operation[]>("/api/operations"),
  runOperation: async (method: string, args: unknown[], confirmed: boolean) => {
    const reply = await request<{ result: unknown }>("/api/operations", { method: "POST", body: { method, args, confirmed, wire: 2 } });
    return fromWire(reply.result);
  },

  servers: () => request<AllowedServer[]>("/api/servers"),
  addServer: (address: string, apiKey?: string) =>
    request<string>("/api/servers", { method: "POST", body: apiKey ? { address, apiKey } : { address } }),
  removeServer: (address: string) => request<string>("/api/servers", { method: "DELETE", body: { address } }),
  toggleServer: (address: string) => request<string>("/api/servers/toggle-block", { method: "POST", body: { address } }),
  reissueKey: (address: string) => request<{ apiKey: string }>("/api/servers/reissue-key", { method: "POST", body: { address } }),

  subaccounts: () => request<Subaccount[]>("/api/subaccounts"),
  createSubaccount: (username: string, password: string, role: "junior" | "senior", adminPassword: string) =>
    request<string>("/api/subaccounts", { method: "POST", body: { username, password, role, adminPassword } }),
  deleteSubaccount: (username: string, adminPassword: string) =>
    request<string>("/api/subaccounts", { method: "DELETE", body: { username, adminPassword } })
};

/** The connection URI a remote client uses, for the host the dashboard is opened on. */
export function connectionUri(server: Pick<AllowedServer, "address" | "apiKey">, host: string): string {
  return `ssdiskdb://${server.apiKey}@${host}/${server.address}`;
}
