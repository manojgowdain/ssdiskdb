import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { SSDiskDBClient, connect } from "../core/index.ts";
import type { KeyPageResult, UsageReport } from "../core/index.ts";
import { scopedClient } from "../core/namespace.ts";
import { KIND_TYPE_NAMES, parseStorageKey, splitNamespace } from "../core/keys.ts";
import { DATA_OPERATIONS, getDataOperation } from "../core/operation-catalog.ts";
import { authenticateRemote, validateApiKey, configOf, LoginThrottle } from "../core/auth.ts";
import { callAdminOperation, callOperation, statusForError, transportTarget } from "../core/service.ts";
import { fromWire, toWire } from "../core/wire-json.ts";
import { BackupBusyError } from "../core/backup-manager.ts";
import type { BackupManager } from "../core/backup-manager.ts";
import { handleHttpApi } from "./http-api.ts";
import {
  certificateCovers, checkCertificate, readSettings, readUploadedTls, removeUploadedTls, saveUploadedTls,
  summarize, validateSettings, writeSettings
} from "./connection.ts";
import type { Listeners } from "./connection.ts";
import { pipeline } from "node:stream/promises";
import { DASHBOARD_UI_ASSETS } from "./ui-assets.generated.ts";
import {
  ConfigStore,
  hashPassword,
  validateAccountPassword,
  verifyPassword,
  validateAccountUsername
} from "../core/config-store.ts";

// Track client heartbeats globally/module level
const activeHeartbeats = new Map<string, number>();

interface SessionData {
  username: string;
  userRole: string;
  expiresAt: number;
  connectionUri?: string;
}
const remoteClients = new Map<string, SSDiskDBClient>();
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Dashboard sessions. Local-account sessions are stored (hashed) in the
 * database's SQLite configuration so they survive restarts and reflect account
 * changes made from the CLI immediately. Remote-connection sessions carry a
 * connection URI with an API key, so they stay in memory only.
 */
class SessionStore {
  private memory = new Map<string, SessionData>();
  constructor(private config?: ConfigStore) {}

  get(token: string | undefined): SessionData | undefined {
    if (!token) return undefined;
    const inMemory = this.memory.get(token);
    if (inMemory) {
      if (Date.now() < inMemory.expiresAt) return inMemory;
      this.memory.delete(token);
      return undefined;
    }
    if (!this.config) return undefined;
    const stored = this.config.getSession(token);
    if (!stored) return undefined;
    // Re-check the account on every request so CLI changes apply at once.
    let role: string | undefined;
    if (stored.role === "admin") {
      role = this.config.getAdmin()?.username === stored.username ? "admin" : undefined;
    } else {
      role = this.config.getSubaccount(stored.username)?.role;
    }
    if (!role) {
      this.config.deleteSession(token);
      return undefined;
    }
    return { username: stored.username, userRole: role, expiresAt: stored.expiresAt };
  }

  has(token: string | undefined): boolean {
    return this.get(token) !== undefined;
  }

  set(token: string, data: SessionData): void {
    if (data.connectionUri || !this.config) {
      this.memory.set(token, data);
      return;
    }
    this.config.createSession(token, { username: data.username, role: data.userRole, expiresAt: data.expiresAt });
  }

  delete(token: string | undefined): void {
    if (!token) return;
    this.memory.delete(token);
    this.config?.deleteSession(token);
  }
}

/** The session cookie; `Secure` when the dashboard is served over HTTPS. */
function sessionCookie(sessionId: string, secure: boolean): string {
  return `session=${sessionId}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
}

function setupInstructions(port: number, token: string, secure: boolean): string {
  return [
    "[SSDiskDB] No admin account exists yet. Create one before using the dashboard:",
    `  - Dashboard: open ${secure ? "https" : "http"}://localhost:${port}/setup?token=${token}`,
    "  - CLI: ssdiskdb credentials --username <name> --password <password> [--path <db-folder>]",
    "    (works while the server is running; or run it before 'ssdiskdb start')"
  ].join("\n");
}

async function getClientForSession(sessionData: SessionData, localClient: SSDiskDBClient): Promise<SSDiskDBClient> {
  if (sessionData.connectionUri) {
    let rClient = remoteClients.get(sessionData.connectionUri);
    if (!rClient) {
      rClient = await connect(sessionData.connectionUri);
      remoteClients.set(sessionData.connectionUri, rClient);
    }
    return rClient;
  }
  return localClient;
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const list: Record<string, string> = {};
  if (!cookieHeader) return list;
  cookieHeader.split(";").forEach(cookie => {
    const parts = cookie.split("=");
    const name = parts.shift()?.trim();
    if (name) {
      list[name] = decodeURIComponent(parts.join("="));
    }
  });
  return list;
}

export interface DashboardServer {
  close(): Promise<void>;
  /** The port it listens on (the one chosen by the system when asked for port 0). */
  port?: number;
  /** One-time token for the first-run setup page while no admin account exists. */
  getSetupToken?(): string | undefined;
}

export interface DashboardTlsOptions {
  key: Buffer | string;
  cert: Buffer | string;
  ca?: Buffer | string | Array<Buffer | string>;
  requestClientCertificate?: boolean;
  rejectUnauthorized?: boolean;
}

/** How the dashboard lists a storage key: its type, owning namespace, and (for hashes and sorted sets) name and field. */
/** Key totals on the Keys page stop at this many matches, so a huge database still answers quickly. */
const KEY_COUNT_LIMIT = 10_000;

/**
 * Page `page` (from 1) of `pageSize` keys matching `filters`, and how many keys
 * match: exactly, or a lower bound once KEY_COUNT_LIMIT keys have been counted.
 */
async function numberedKeyPage(
  client: SSDiskDBClient,
  filters: { search?: string; type?: string; namespace?: string },
  page: number,
  pageSize: number
): Promise<{ entries: KeyPageResult["entries"]; total: number; exact: boolean }> {
  const skip = (page - 1) * pageSize;
  const countUpTo = Math.max(KEY_COUNT_LIMIT, skip + pageSize);
  const entries: KeyPageResult["entries"] = [];
  let total = 0;
  let cursor: string | undefined;
  do {
    const batch = await client.getAllKeysPage({ ...filters, limit: 500, cursor });
    for (const entry of batch.entries) {
      if (total >= skip && entries.length < pageSize) entries.push(entry);
      total++;
    }
    cursor = batch.cursor ?? undefined;
  } while (cursor && total < countUpTo);
  return { entries, total, exact: cursor === undefined };
}

function parseKey(rawKey: string): { type: string; server: string; key: string; name?: string } {
  const types: Record<string, string> = {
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
  };
  const parsed = parseStorageKey(rawKey);
  if (!parsed) return { type: "unknown", server: "Local", key: rawKey };
  const { server, key } = splitNamespace(parsed.name);
  if (parsed.field !== undefined) return { type: types[parsed.kind], server, name: key, key: parsed.field };
  return { type: types[parsed.kind], server, key };
}

/** Each open Pub/Sub event stream holds a connection and a listener; cap them. */
const MAX_EVENT_STREAMS = 32;

/** The Overview page stops counting after this many stored records, so a huge database still answers quickly. */
const OVERVIEW_RECORD_LIMIT = 50_000;

/**
 * Distinct keys by type and by namespace. A hash or sorted set counts once,
 * however many fields it has, as `dbsize()` counts it. `exact` is false when
 * counting stopped at OVERVIEW_RECORD_LIMIT records.
 */
async function keyOverview(client: SSDiskDBClient): Promise<{
  total: number;
  exact: boolean;
  types: Record<string, number>;
  namespaces: Record<string, number>;
}> {
  const remoteId = (client as any).serverId && (client as any).serverId !== "Local" ? String((client as any).serverId) : undefined;
  const seen = new Set<string>();
  const types: Record<string, number> = {};
  const namespaces: Record<string, number> = {};
  let records = 0;
  let cursor: string | undefined;
  do {
    const batch = await client.getAllKeysPage({ limit: 500, cursor });
    for (const entry of batch.entries) {
      records++;
      const parsed = parseKey(entry.key);
      const server = remoteId ?? parsed.server;
      const id = JSON.stringify([server, parsed.type, parsed.name ?? parsed.key]);
      if (seen.has(id)) continue;
      seen.add(id);
      types[parsed.type] = (types[parsed.type] ?? 0) + 1;
      namespaces[server] = (namespaces[server] ?? 0) + 1;
    }
    cursor = batch.cursor ?? undefined;
  } while (cursor && records < OVERVIEW_RECORD_LIMIT);
  return { total: seen.size, exact: cursor === undefined, types, namespaces };
}

const UI_SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer"
};

/**
 * Serves the embedded React UI. Hashed files under /assets/ are cached for a
 * year; every other path gets the app shell, which routes on the client.
 */
function serveUi(url: string, res: http.ServerResponse, headOnly: boolean): void {
  const asset = DASHBOARD_UI_ASSETS[url];
  if (!asset && url.startsWith("/assets/")) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
    return;
  }
  const chosen = asset ?? DASHBOARD_UI_ASSETS["/index.html"];
  if (!chosen) {
    res.writeHead(503, { "Content-Type": "text/plain" });
    res.end("The dashboard UI is not built. Run `npm run build:dashboard` in sdk/.");
    return;
  }
  const body = Buffer.from(chosen.body, chosen.encoding);
  res.writeHead(200, {
    "Content-Type": chosen.type,
    "Cache-Control": url.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    ...UI_SECURITY_HEADERS
  });
  res.end(headOnly ? undefined : body);
}

/**
 * False when a browser reports that the request comes from another site or
 * origin. Browsers send Sec-Fetch-Site and Origin; scripts and the CLI send
 * neither, and they cannot ride a browser's session cookie.
 */
export function isTrustedBrowserRequest(req: http.IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (typeof site === "string" && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== "string" || origin === "null") return false;
  try {
    const host = new URL(origin).host;
    const forwarded = req.headers["x-forwarded-host"];
    const allowed = [req.headers.host, typeof forwarded === "string" ? forwarded.split(",")[0].trim() : undefined];
    return allowed.includes(host);
  } catch {
    return false;
  }
}

/** "server-id @ host" for a connection URI, without its API key. */
function describeConnection(uri: string): string {
  try {
    const parsed = new URL(uri);
    return `${decodeURIComponent(parsed.pathname.substring(1)) || "remote"} @ ${parsed.host}`;
  } catch {
    return "remote server";
  }
}

export function startDashboardServer(
  client: SSDiskDBClient,
  port: number,
  getCredentials: () => Promise<{ username: string; passwordHash: string }>,
  tls?: DashboardTlsOptions,
  host?: string
): Promise<DashboardServer> {
  const config = configOf(client);
  const sessions = new SessionStore(config);
  // The certificate the dashboard serves now; an upload from the Connect page replaces it in place.
  let currentTls = tls;
  // Whether that certificate is the one uploaded from the Connect page (not --tls-key/--tls-cert).
  const uploadedAtStart = readUploadedTls((client as any).storagePath);
  let tlsFromUpload = Boolean(tls && uploadedAtStart && String(uploadedAtStart.cert).trim() === String(tls.cert).trim());
  let setupToken: string | undefined;

  /** True while a local database has no admin account yet. */
  const setupRequired = (): boolean => Boolean(config && !config.getAdmin());
  // `ssdiskdb start --remote/--grpc`: this dashboard is a console for one remote namespace.
  const dedicatedRemote = (client as any).remoteUrl !== undefined || Reflect.get(client, "grpcStub") !== undefined;
  const remoteConsoleLabel = (): string => {
    const options = Reflect.get(client, "options") as { serverId?: string; target?: string } | undefined;
    const serverId = (client as any).serverId ?? options?.serverId ?? "remote";
    return `${serverId} @ ${(client as any).remoteUrl ?? options?.target ?? "remote server"}`;
  };
  const ensureSetupToken = (): string => {
    if (!setupToken) {
      setupToken = crypto.randomBytes(32).toString("base64url");
      console.log(setupInstructions(port, setupToken, Boolean(tls)));
    }
    return setupToken;
  };
  const setupTokenMatches = (supplied: unknown): boolean => {
    if (!setupToken || typeof supplied !== "string") return false;
    const expected = crypto.createHash("sha256").update(setupToken).digest();
    const actual = crypto.createHash("sha256").update(supplied).digest();
    return crypto.timingSafeEqual(expected, actual);
  };
  const loginThrottle = new LoginThrottle();
  // A usage report reads the whole keyspace: share one between viewers for a few seconds.
  let usageReport: { at: number; report: Promise<UsageReport> } | undefined;
  const currentUsage = (fresh: boolean): Promise<UsageReport> => {
    if (!usageReport || Date.now() - usageReport.at > (fresh ? 2_000 : 30_000)) {
      const report = (client as any).usage() as Promise<UsageReport>;
      usageReport = { at: Date.now(), report };
      report.catch(() => { usageReport = undefined; });
    }
    return usageReport.report;
  };
  /**
   * Checks a local username and password. Returns the account role, or
   * undefined. A hash stored by an older version is replaced on success.
   */
  const authenticateLocal = async (username: unknown, password: unknown): Promise<string | undefined> => {
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) return undefined;
    const admin = await getCredentials();
    if (admin.username && admin.passwordHash && username === admin.username) {
      const result = verifyPassword(password, admin.passwordHash);
      if (!result.ok) return undefined;
      if (result.needsRehash) config?.setAdmin(username, hashPassword(password));
      return "admin";
    }
    const subaccount = config?.getSubaccount(username);
    if (!subaccount) return undefined;
    const result = verifyPassword(password, subaccount.passwordHash);
    if (!result.ok) return undefined;
    if (result.needsRehash) config?.upsertSubaccount(username, hashPassword(password), subaccount.role, subaccount.createdAt);
    return subaccount.role;
  };
  /**
   * authenticateLocal behind the per-address, per-username failure limit.
   * Returns the role, undefined for a wrong password, or the wait in
   * milliseconds when the caller must slow down.
   */
  const throttledLogin = async (
    req: http.IncomingMessage,
    username: unknown,
    password: unknown
  ): Promise<{ role?: string; retryAfterMs?: number }> => {
    const key = `${req.socket.remoteAddress ?? ""}|${String(username)}`;
    const wait = loginThrottle.check(key);
    if (wait > 0) return { retryAfterMs: wait };
    const role = await authenticateLocal(username, password);
    if (role) loginThrottle.succeed(key);
    else loginThrottle.fail(key);
    return { role };
  };
  if (setupRequired()) ensureSetupToken();

  // Open Pub/Sub event streams. Each holds its connection open, so close() ends them.
  const eventStreams = new Set<http.ServerResponse>();

  return new Promise((resolve, reject) => {
    const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
      // Response compression interception using native Node.js zlib
      const originalWriteHead = res.writeHead;
      const originalEnd = res.end;
      const chunks: Buffer[] = [];
      let capturedStatusCode = 200;
      let capturedHeaders: any = {};

      res.writeHead = function (statusCode: any, reasonOrHeaders?: any, objHeaders?: any) {
        capturedStatusCode = statusCode;
        const headers = objHeaders || reasonOrHeaders;
        if (headers) {
          capturedHeaders = { ...capturedHeaders, ...headers };
        }
        return res;
      } as any;

      res.end = function (chunk?: any, encodingOrCb?: any, cb?: any) {
        let callback = cb;
        if (typeof encodingOrCb === "function") {
          callback = encodingOrCb;
        }

        if (chunk) {
          const buf = typeof chunk === "string" 
            ? Buffer.from(chunk, (typeof encodingOrCb === "string" ? encodingOrCb : "utf8") as any) 
            : chunk;
          chunks.push(buf);
        }

        const bodyBuffer = Buffer.concat(chunks);
        const acceptEncoding = req.headers["accept-encoding"] as string | undefined || "";
        const allHeaders = { ...res.getHeaders(), ...capturedHeaders };
        
        // Normalize headers to check compressibility
        const normalizedHeaders: Record<string, string> = {};
        for (const k of Object.keys(allHeaders)) {
          normalizedHeaders[k.toLowerCase()] = String(allHeaders[k]);
        }

        const contentType = normalizedHeaders["content-type"] || "";
        const isCompressible = contentType.includes("json") || 
                              contentType.includes("html") || 
                              contentType.includes("text") || 
                              contentType.includes("javascript") || 
                              contentType.includes("css");

        if (bodyBuffer.length < 1024 || !isCompressible || normalizedHeaders["content-encoding"]) {
          originalWriteHead.call(res, capturedStatusCode, allHeaders);
          return originalEnd.call(res, bodyBuffer, callback);
        }

        // Apply compression: Brotli > Gzip > Deflate
        if (acceptEncoding.includes("br") && typeof zlib.brotliCompress === "function") {
          zlib.brotliCompress(bodyBuffer, (err, compressed) => {
            if (err) {
              originalWriteHead.call(res, capturedStatusCode, allHeaders);
              return originalEnd.call(res, bodyBuffer, callback);
            }
            delete allHeaders["content-length"];
            delete allHeaders["Content-Length"];
            allHeaders["Content-Encoding"] = "br";
            allHeaders["Content-Length"] = String(compressed.length);
            originalWriteHead.call(res, capturedStatusCode, allHeaders);
            return originalEnd.call(res, compressed, callback);
          });
        } else if (acceptEncoding.includes("gzip")) {
          zlib.gzip(bodyBuffer, (err, compressed) => {
            if (err) {
              originalWriteHead.call(res, capturedStatusCode, allHeaders);
              return originalEnd.call(res, bodyBuffer, callback);
            }
            delete allHeaders["content-length"];
            delete allHeaders["Content-Length"];
            allHeaders["Content-Encoding"] = "gzip";
            allHeaders["Content-Length"] = String(compressed.length);
            originalWriteHead.call(res, capturedStatusCode, allHeaders);
            return originalEnd.call(res, compressed, callback);
          });
        } else if (acceptEncoding.includes("deflate")) {
          zlib.deflate(bodyBuffer, (err, compressed) => {
            if (err) {
              originalWriteHead.call(res, capturedStatusCode, allHeaders);
              return originalEnd.call(res, bodyBuffer, callback);
            }
            delete allHeaders["content-length"];
            delete allHeaders["Content-Length"];
            allHeaders["Content-Encoding"] = "deflate";
            allHeaders["Content-Length"] = String(compressed.length);
            originalWriteHead.call(res, capturedStatusCode, allHeaders);
            return originalEnd.call(res, compressed, callback);
          });
        } else {
          originalWriteHead.call(res, capturedStatusCode, allHeaders);
          return originalEnd.call(res, bodyBuffer, callback);
        }
        return res;
      } as any;

      const requestUrl = new URL(req.url || "/", "http://localhost");
      const url = requestUrl.pathname;
      const method = req.method || "GET";

      // 1. Check if it's a remote client API request or a public health check
      const isClientApi = ["/api/handshake", "/api/heartbeat", "/api/rpc", "/health"].includes(url);

      // Prometheus scrape endpoint. Needs either the bearer token in
      // SSDISKDB_METRICS_TOKEN or a signed-in local admin session.
      if (url === "/metrics" && method === "GET") {
        const token = process.env.SSDISKDB_METRICS_TOKEN;
        const header = req.headers.authorization;
        const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
        const bearerOk = Boolean(token) && typeof header === "string" && header.startsWith("Bearer ") &&
          crypto.timingSafeEqual(digest(header.slice(7)), digest(token!));
        const session = sessions.get(parseCookies(req.headers.cookie).session);
        const sessionOk = session?.userRole === "admin" && !session.connectionUri;
        if (!bearerOk && !sessionOk) {
          res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
          res.end(JSON.stringify({ error: "Metrics need Authorization: Bearer <SSDISKDB_METRICS_TOKEN> or an admin session" }));
          return;
        }
        const metricsText = (client as any).metricsText;
        if (typeof metricsText !== "function") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Metrics are only available for a local database" }));
          return;
        }
        try {
          const body = await metricsText.call(client);
          res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
          res.end(body);
        } catch (error: any) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: error?.message ?? "metrics failed" }));
        }
        return;
      }

      // The /v1 data API has its own sign-in (a server ID and API key), never the dashboard session.
      if (url === "/v1" || url.startsWith("/v1/")) {
        if (method !== "GET" && method !== "HEAD" && !isTrustedBrowserRequest(req)) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Cross-site request refused" }));
          return;
        }
        await handleHttpApi(client, req, res, requestUrl);
        return;
      }

      // Decode as a stream: a character split between two chunks must not break. Backup files stay bytes.
      if (url !== "/api/backups/file") req.setEncoding("utf8");

      if ((method === "GET" || method === "HEAD") && !url.startsWith("/api/") && url !== "/health") {
        serveUi(url, res, method === "HEAD");
        return;
      }

      if (!isClientApi && !["GET", "HEAD", "OPTIONS"].includes(method) && !isTrustedBrowserRequest(req)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Cross-site request refused" }));
        return;
      }

      if (url === "/api/session" && method === "GET") {
        let session: Record<string, unknown>;
        if (dedicatedRemote) {
          session = { setupRequired: false, authenticated: true, username: "admin", role: "admin", remote: true, connection: remoteConsoleLabel() };
        } else if (setupRequired()) {
          ensureSetupToken();
          session = { setupRequired: true, authenticated: false };
        } else {
          const current = sessions.get(parseCookies(req.headers.cookie).session);
          session = current
            ? {
                setupRequired: false,
                authenticated: true,
                username: current.username,
                role: current.userRole,
                remote: Boolean(current.connectionUri),
                ...(current.connectionUri ? { connection: describeConnection(current.connectionUri) } : {})
              }
            : { setupRequired: false, authenticated: false };
        }
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(session));
        return;
      }

      let authenticated = false;
      let userRole = "";
      let reqUsername = "";

      if (!isClientApi) {
        // If it's a dedicated remote client console, auto-authenticate
        if (dedicatedRemote) {
          authenticated = true;
          userRole = "admin";
          reqUsername = "admin";
        } else if (setupRequired()) {
          // First run: no admin account exists. Only the setup page and setup
          // endpoint are available until one is created.
          ensureSetupToken();
          if (url === "/api/setup" && method === "POST") {
            // handled below
          } else if (url === "/api/login" && method === "POST") {
            res.writeHead(409, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              error: "No admin account exists yet. Create the admin account first (dashboard setup page or 'ssdiskdb credentials').",
              setupRequired: true
            }));
            return;
          } else if (url.startsWith("/api/")) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Admin account setup required", setupRequired: true }));
            return;
          } else {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("Not Found");
            return;
          }
        } else {
          setupToken = undefined;
          // 1. Session cookie
          const cookies = parseCookies(req.headers.cookie);
          const sessionData = sessions.get(cookies.session);
          if (sessionData) {
            authenticated = true;
            userRole = sessionData.userRole;
            reqUsername = sessionData.username;
          }

          // 2. Fallback: HTTP Basic authentication for scripts.
          if (!authenticated && req.headers.authorization && req.headers.authorization.startsWith("Basic ")) {
            try {
              const decoded = Buffer.from(req.headers.authorization.substring(6), "base64").toString("utf8");
              const separator = decoded.indexOf(":");
              const basicUser = separator >= 0 ? decoded.substring(0, separator) : decoded;
              const basicPass = separator >= 0 ? decoded.substring(separator + 1) : "";
              const { role } = await throttledLogin(req, basicUser, basicPass);
              if (role) {
                authenticated = true;
                userRole = role;
                reqUsername = basicUser;
              }
            } catch (e) {}
          }
        }

        // Handle unauthenticated requests
        if (!authenticated) {
          if ((url === "/api/login" || url === "/api/setup") && method === "POST") {
            // Allow login and setup endpoints to proceed
          } else if (url === "/api/logout") {
            // Allow logout endpoint to proceed
          } else {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Unauthorized" }));
            return;
          }
        }

        // Store user details on request
        if (authenticated) {
          (req as any).userRole = userRole;
          (req as any).username = reqUsername;
        }
      }

      // API: First-run admin account setup
      if (url === "/api/setup" && method === "POST") {
        let body = "";
        req.on("data", chunk => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        req.on("end", () => {
          const reply = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { "Content-Type": "application/json", ...headers });
            res.end(JSON.stringify(payload));
          };
          try {
            if (!config) return reply(501, { error: "Account setup is only available for local databases" });
            if (config.getAdmin()) return reply(409, { error: "An admin account already exists. Sign in instead." });
            const payload = JSON.parse(body || "{}");
            if (!setupTokenMatches(payload.token)) {
              return reply(403, { error: "Invalid or missing setup token. Use the setup link printed in the server console." });
            }
            const usernameError = validateAccountUsername(payload.username);
            if (usernameError) return reply(400, { error: usernameError });
            const passwordError = validateAccountPassword(payload.password);
            if (passwordError) return reply(400, { error: passwordError });
            if (!config.createAdminIfAbsent(payload.username, hashPassword(payload.password))) {
              return reply(409, { error: "An admin account already exists. Sign in instead." });
            }
            setupToken = undefined;
            const sessionId = crypto.randomBytes(32).toString("hex");
            sessions.set(sessionId, { username: payload.username, userRole: "admin", expiresAt: Date.now() + SESSION_TTL_MS });
            console.log(`[SSDiskDB] Admin account "${payload.username}" created from the dashboard setup page.`);
            reply(200, { status: "ok", role: "admin", username: payload.username }, { "Set-Cookie": sessionCookie(sessionId, Boolean(tls)) });
          } catch (e: any) {
            reply(400, { error: "Bad Request: " + e.message });
          }
        });
        return;
      }

      // API: Login
      if (url === "/api/login" && method === "POST") {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", async () => {
          try {
            const payload = JSON.parse(body);
            const loginType = payload.type || "local";

            if (loginType === "remote") {
              const connectionUri = payload.connectionUri;
              if (!connectionUri) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Connection URI is required" }));
                return;
              }
              // Only remote connection URIs are accepted. A plain string would
              // otherwise be opened as a local LevelDB folder on this server.
              if (typeof connectionUri !== "string" || !/^ssdiskdb(\+grpc|\+https)?:\/\//.test(connectionUri)) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Connection URI must start with ssdiskdb://, ssdiskdb+https:// or ssdiskdb+grpc://" }));
                return;
              }
              // Verify connection
              try {
                const testClient = await connect(connectionUri);
                await testClient.close();
              } catch (err: any) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: `Connection failed: ${err.message}` }));
                return;
              }

              // Extract serverId/host for display user
              let displayUser = "remote-server";
              try {
                const parsedUri = new URL(connectionUri);
                displayUser = parsedUri.pathname.substring(1) || "remote-server";
              } catch(e){}

              const sessionId = crypto.randomBytes(32).toString("hex");
              sessions.set(sessionId, {
                username: displayUser,
                userRole: "admin",
                expiresAt: Date.now() + SESSION_TTL_MS,
                connectionUri: connectionUri
              });
              res.writeHead(200, {
                "Set-Cookie": sessionCookie(sessionId, Boolean(tls)),
                "Content-Type": "application/json"
              });
              res.end(JSON.stringify({ status: "ok", role: "admin", username: displayUser }));
              return;
            }

            const loginUsername = payload.username;
            const loginPassword = payload.password;
            if (!loginUsername || !loginPassword) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Username and password are required" }));
              return;
            }

            const { role: targetRole, retryAfterMs } = await throttledLogin(req, loginUsername, loginPassword);
            if (retryAfterMs !== undefined) {
              res.writeHead(429, { "Content-Type": "application/json", "Retry-After": String(Math.ceil(retryAfterMs / 1000)) });
              res.end(JSON.stringify({ error: "Too many failed sign-ins. Try again later." }));
              return;
            }
            if (targetRole) {
              const sessionId = crypto.randomBytes(32).toString("hex");
              sessions.set(sessionId, {
                username: loginUsername,
                userRole: targetRole,
                expiresAt: Date.now() + SESSION_TTL_MS
              });
              res.writeHead(200, {
                "Set-Cookie": sessionCookie(sessionId, Boolean(tls)),
                "Content-Type": "application/json"
              });
              res.end(JSON.stringify({ status: "ok", role: targetRole, username: loginUsername }));
            } else {
              res.writeHead(401, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Invalid username or password" }));
            }
          } catch (e: any) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Bad Request: " + e.message }));
          }
        });
        return;
      }

      // Health check endpoint (used by Docker HEALTHCHECK and load balancers).
      // Bypasses authentication: it only reports whether the server is alive.
      // 503 only when storage itself fails; "degraded" (low disk) still answers 200.
      // No details are exposed here: use 'ssdiskdb health' for the full report.
      if (url === "/health" && method === "GET") {
        let status = "ok";
        const health = (client as any).health;
        if (typeof health === "function") {
          try {
            status = (await health.call(client)).status;
          } catch {
            status = "error";
          }
        }
        res.writeHead(status === "error" ? 503 : 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status, service: "ssdiskdb" }));
        return;
      }

      // API: Logout
      if (url === "/api/logout") {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies.session;
        if (token) {
          const sessionData = sessions.get(token);
          if (sessionData && sessionData.connectionUri) {
            const rClient = remoteClients.get(sessionData.connectionUri);
            if (rClient) {
              rClient.close().catch(() => {});
              remoteClients.delete(sessionData.connectionUri);
            }
          }
          sessions.delete(token);
        }
        if (method === "GET") {
          res.writeHead(302, {
            "Set-Cookie": `session=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${tls ? "; Secure" : ""}`,
            "Location": "/"
          });
          res.end();
        } else {
          res.writeHead(200, {
            "Set-Cookie": "session=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0",
            "Content-Type": "application/json"
          });
          res.end(JSON.stringify({ status: "ok" }));
        }
        return;
      }

      // API: Get all keys
      if (url === "/api/keys" && method === "GET") {
        try {
          const cookies = parseCookies(req.headers.cookie);
          const sessionData = sessions.get(cookies.session);
          let currentClient: SSDiskDBClient = client;
          if (sessionData && sessionData.connectionUri) {
            currentClient = await getClientForSession(sessionData, client);
          }

          const toRow = (item: { key: string; value: any; expiresAt?: number }) => {
            const parsed = parseKey(item.key);
            const displayServer = (currentClient as any).serverId && (currentClient as any).serverId !== "Local"
              ? (currentClient as any).serverId
              : parsed.server;
            return {
              type: parsed.type,
              server: displayServer,
              key: parsed.key,
              name: parsed.name || "",
              fullName: parsed.name ? `${parsed.name}:${parsed.key}` : parsed.key,
              rawKey: item.key,
              value: item.value,
              expiresAt: item.expiresAt ?? null
            };
          };
          const filters = {
            search: requestUrl.searchParams.get("search") || undefined,
            type: requestUrl.searchParams.get("type") || undefined,
            namespace: requestUrl.searchParams.get("namespace") || undefined
          };

          // Numbered pages (?page=N): the page's rows and how many keys match.
          const pageParam = requestUrl.searchParams.get("page");
          if (pageParam !== null) {
            const pageNumber = Number(pageParam);
            const pageSize = requestUrl.searchParams.has("limit") ? Number(requestUrl.searchParams.get("limit")) : 50;
            if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) {
              res.writeHead(400, { "Content-Type": "text/plain" });
              res.end("page must be a whole number from 1");
              return;
            }
            if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
              res.writeHead(400, { "Content-Type": "text/plain" });
              res.end("limit must be a whole number from 1 to 500");
              return;
            }
            if (typeof currentClient.getAllKeysPage !== "function") {
              res.writeHead(501, { "Content-Type": "text/plain" });
              res.end("Paginated key listing is unavailable for this connection type");
              return;
            }
            const result = await numberedKeyPage(currentClient, filters, pageNumber, pageSize);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              entries: result.entries.map(toRow),
              cursor: null,
              page: pageNumber,
              pageSize,
              total: result.total,
              exact: result.exact
            }));
            return;
          }

          const paged = requestUrl.searchParams.has("limit") ||
            requestUrl.searchParams.has("cursor") ||
            requestUrl.searchParams.has("search") ||
            requestUrl.searchParams.has("type") ||
            requestUrl.searchParams.has("namespace");
          if (paged && typeof currentClient.getAllKeysPage !== "function") {
            res.writeHead(501, { "Content-Type": "text/plain" });
            res.end("Paginated key listing is unavailable for this connection type");
            return;
          } else if (paged) {
            const page = await currentClient.getAllKeysPage({
              cursor: requestUrl.searchParams.get("cursor") || undefined,
              limit: requestUrl.searchParams.has("limit") ? Number(requestUrl.searchParams.get("limit")) : 100,
              search: requestUrl.searchParams.get("search") || undefined,
              type: requestUrl.searchParams.get("type") || undefined,
              namespace: requestUrl.searchParams.get("namespace") || undefined
            });
            const entries = page.entries.map(toRow);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ entries, cursor: page.cursor }));
          } else if (typeof currentClient.getAllKeys === "function") {
            const list = await currentClient.getAllKeys();
            const parsedList = list.map(toRow);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(parsedList));
          } else {
            res.writeHead(501, { "Content-Type": "text/plain" });
            res.end("Not implemented for this connection type");
          }
        } catch (e: any) {
          const status = e instanceof TypeError || e instanceof RangeError ? 400 : 500;
          res.writeHead(status, { "Content-Type": "text/plain" });
          res.end("Error fetching keys: " + e.message);
        }
        return;
      }

      if (url === "/api/stats" && method === "GET") {
        try {
          const cookies = parseCookies(req.headers.cookie);
          const sessionData = sessions.get(cookies.session);
          const currentClient = sessionData?.connectionUri
            ? await getClientForSession(sessionData, client)
            : client;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(await currentClient.stats()));
        } catch (error: any) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: error.message }));
        }
        return;
      }

      // API: Pub/Sub. The broker lives in this process, so only a local database has one.
      if (url.startsWith("/api/pubsub/")) {
        const sessionData = sessions.get(parseCookies(req.headers.cookie).session);
        if (sessionData?.connectionUri) {
          res.writeHead(501, { "Content-Type": "text/plain" });
          res.end("Pub/Sub runs inside the server process: it is unavailable over a remote connection");
          return;
        }

        // Live messages as server-sent events: data: {"channel","message","at"}.
        if (url === "/api/pubsub/events" && method === "GET") {
          const pattern = requestUrl.searchParams.get("pattern") || "*";
          if (pattern.length > 256) {
            res.writeHead(400, { "Content-Type": "text/plain" });
            res.end("pattern must be at most 256 characters");
            return;
          }
          if (eventStreams.size >= MAX_EVENT_STREAMS) {
            res.writeHead(429, { "Content-Type": "text/plain", "Retry-After": "10" });
            res.end(`At most ${MAX_EVENT_STREAMS} event streams can be open at once`);
            return;
          }
          // Subscribe before the headers go out: a client that has the headers is listening.
          const subscription = await client.psubscribe(pattern, (channel, message) => {
            res.write(`data: ${JSON.stringify({ channel, message, at: Date.now() })}\n\n`);
          });
          // Stream straight to the socket: the compression wrapper above buffers until end().
          res.writeHead = originalWriteHead;
          res.end = originalEnd;
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no"
          });
          res.write("retry: 3000\n\n");
          eventStreams.add(res);
          const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
          (heartbeat as unknown as { unref?: () => void }).unref?.();
          const stop = () => {
            clearInterval(heartbeat);
            subscription.unsubscribe();
            eventStreams.delete(res);
          };
          res.once("close", stop);
          return;
        }

        if (url === "/api/pubsub/channels" && method === "GET") {
          const channels = await client.pubsubChannels("*");
          const counted = await Promise.all(channels.map(async (channel) => ({ channel, subscribers: await client.pubsubNumsub(channel) })));
          counted.sort((a, b) => b.subscribers - a.subscribers || a.channel.localeCompare(b.channel));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(counted));
          return;
        }

        if (url === "/api/pubsub/publish" && method === "POST") {
          if ((req as any).userRole === "junior") {
            res.writeHead(403, { "Content-Type": "text/plain" });
            res.end("Forbidden: Junior Developers have read-only access");
            return;
          }
          let body = "";
          req.on("data", (chunk) => {
            body += chunk;
            if (body.length > 64 * 1024) req.destroy();
          });
          req.on("end", async () => {
            const refuse = (text: string) => {
              res.writeHead(400, { "Content-Type": "text/plain" });
              res.end(text);
            };
            let input: any;
            try { input = JSON.parse(body); } catch { return refuse("The body must be JSON"); }
            if (typeof input?.channel !== "string" || !input.channel || input.channel.length > 256) {
              return refuse("channel must be a string of 1 to 256 characters");
            }
            if (typeof input.message !== "string") return refuse("message must be a string");
            try {
              const receivers = await client.publish(input.channel, input.message);
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ receivers }));
            } catch (error: any) {
              res.writeHead(500, { "Content-Type": "text/plain" });
              res.end("Publish failed: " + error.message);
            }
          });
          return;
        }
      }

      // API: what the Overview charts show, distinct keys by type and by namespace.
      if (url === "/api/overview" && method === "GET") {
        try {
          const cookies = parseCookies(req.headers.cookie);
          const sessionData = sessions.get(cookies.session);
          const currentClient = sessionData?.connectionUri
            ? await getClientForSession(sessionData, client)
            : client;
          if (typeof currentClient.getAllKeysPage !== "function") {
            res.writeHead(501, { "Content-Type": "text/plain" });
            res.end("Key counts are unavailable for this connection type");
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(await keyOverview(currentClient)));
        } catch (error: any) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: error.message }));
        }
        return;
      }

      if (url === "/api/operations" && method === "GET") {
        // Every transport, gRPC included, runs the whole catalog through the service layer.
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(DATA_OPERATIONS.filter((operation) => operation.dashboardVisible !== false)));
        return;
      }

      if (url === "/api/operations" && method === "POST") {
        let body = "";
        req.on("data", (chunk) => { body += chunk; });
        req.on("end", async () => {
          try {
            const payload = JSON.parse(body);
            const operation = typeof payload.method === "string" ? getDataOperation(payload.method) : undefined;
            if (!operation || operation.dashboardVisible === false) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: `Unknown operation: ${payload.method}` }));
              return;
            }
            if (operation.adminOnly && (req as any).userRole !== "admin") {
              res.writeHead(403, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Administrator role required" }));
              return;
            }

            const cookies = parseCookies(req.headers.cookie);
            const sessionData = cookies.session ? sessions.get(cookies.session) : null;
            const currentClient = sessionData?.connectionUri
              ? await getClientForSession(sessionData, client)
              : client;
            const wire = payload.wire === 2;
            const result = await callOperation(transportTarget(currentClient), operation.name, wire ? fromWire(payload.args) : payload.args, {
              readOnly: (req as any).userRole === "junior",
              requireConfirmation: true,
              confirmed: payload.confirmed === true
            });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ result: wire ? toWire(result) : result === undefined ? null : result }));
          } catch (error: any) {
            const status = statusForError(error);
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: error.message }));
          }
        });
        return;
      }

      // API: Client Handshake
      if (url === "/api/handshake" && method === "GET") {
        const apiKey = req.headers["x-api-key"] as string | undefined;
        const serverId = req.headers["x-server-id"] as string | undefined;
        const clientIp = req.socket.remoteAddress || "";

        const allowed = await validateApiKey(client, clientIp, serverId, apiKey);
        if (!allowed) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: Invalid API Key or Server ID");
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", message: "Handshake successful" }));
        return;
      }

      // API: Client Heartbeat
      if (url === "/api/heartbeat" && method === "POST") {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", async () => {
          try {
            const payload = JSON.parse(body);
            const serverId = payload.serverId;
            const apiKey = req.headers["x-api-key"] as string | undefined;
            const clientIp = req.socket.remoteAddress || "";

            const identity = authenticateRemote(client, clientIp, serverId, apiKey);
            if (!identity) {
              res.writeHead(403, { "Content-Type": "text/plain" });
              res.end("Forbidden: Client server not allowed");
              return;
            }

            activeHeartbeats.set(identity.address, Date.now());
            if (clientIp) {
              activeHeartbeats.set(clientIp.startsWith("::ffff:") ? clientIp.substring(7) : clientIp, Date.now());
            }

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "ok" }));
          } catch (e: any) {
            res.writeHead(statusForError(e), { "Content-Type": "text/plain" });
            res.end("Error: " + e.message);
          }
        });
        return;
      }

      // API: Client RPC Endpoint
      if (url === "/api/rpc" && method === "POST") {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", async () => {
          try {
            const payload = JSON.parse(body);
            const { action, args } = payload;
            const serverId = req.headers["x-server-id"] as string | undefined;
            const apiKey = req.headers["x-api-key"] as string | undefined;
            const clientIp = req.socket.remoteAddress || "";

            const identity = authenticateRemote(client, clientIp, serverId, apiKey);
            if (!identity) {
              res.writeHead(403, { "Content-Type": "text/plain" });
              res.end("Forbidden: Client server not allowed");
              return;
            }
            // Remote callers always work inside their own namespace, outside local transactions.
            const rpcClient = scopedClient(transportTarget(client), identity.address);
            const wire = payload.wire === 2;
            const result = await callOperation(rpcClient, action, wire ? fromWire(args) : args);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ result: wire ? toWire(result) : result }));
          } catch (e: any) {
            const status = statusForError(e);
            res.writeHead(status, { "Content-Type": "text/plain" });
            res.end("RPC Error: " + e.message);
          }
        });
        return;
      }

      // Block remote session connections from accessing or modifying local server configs / sub-accounts
      if (url.startsWith("/api/servers") || url.startsWith("/api/subaccounts")) {
        const cookies = parseCookies(req.headers.cookie);
        const sessionData = cookies.session ? sessions.get(cookies.session) : null;
        if (sessionData && sessionData.connectionUri) {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: Action not supported on remote server connections");
          return;
        }
      }

      // Allowed servers and sub-accounts live in the SQLite configuration store.
      const readJsonBody = (): Promise<any> => new Promise((resolveBody, rejectBody) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
          if (body.length > 64 * 1024) {
            rejectBody(new Error("Request body is too large"));
            req.destroy();
          }
        });
        req.on("end", () => {
          try { resolveBody(JSON.parse(body || "{}")); } catch (error) { rejectBody(error); }
        });
        req.on("error", rejectBody);
      });
      const sendText = (status: number, text: string) => {
        res.writeHead(status, { "Content-Type": "text/plain" });
        res.end(text);
      };
      const sendJson = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      const isConfigRoute = url.startsWith("/api/servers") || url.startsWith("/api/subaccounts");
      if (isConfigRoute && !config) {
        sendText(501, "Server and account management is only available for local databases");
        return;
      }
      const role = (req as any).userRole as string;
      const verifyAdminPassword = async (adminPassword: unknown): Promise<boolean> => {
        if (typeof adminPassword !== "string" || !adminPassword) return false;
        const admin = await getCredentials();
        return verifyPassword(adminPassword, admin.passwordHash).ok;
      };

      // Connect page: the real listeners, the public address and the HTTPS certificate.
      if (url === "/api/connection" || url === "/api/connection/tls") {
        const sessionData = sessions.get(parseCookies(req.headers.cookie).session);
        const storagePath = (client as any).storagePath as string | undefined;
        if (!config || !storagePath || sessionData?.connectionUri || dedicatedRemote) {
          return sendText(501, "Connection settings are only available on the server that owns the database");
        }
        const describe = () => {
          const listeners: Listeners = typeof (client as any).listeners === "function" ? (client as any).listeners() : {};
          const settings = readSettings(config) ?? { https: listeners.dashboard?.tls ? "server" as const : "none" as const };
          const uploaded = readUploadedTls(storagePath);
          let certificate: ReturnType<typeof summarize> | undefined;
          if (uploaded) {
            try { certificate = summarize(new crypto.X509Certificate(uploaded.cert)); } catch { certificate = undefined; }
          }
          const source = !currentTls ? null : tlsFromUpload ? "dashboard" : "flags";
          return {
            listeners,
            settings,
            canEdit: role === "admin",
            tls: {
              active: Boolean(currentTls),
              // "flags": --tls-key/--tls-cert, which win over an uploaded certificate at start.
              source,
              uploaded: certificate ?? null,
              coversDomain: certificate && settings.domain ? certificateCovers(certificate.names, settings.domain) : null,
              // An upload starts HTTPS, and a removal stops it, only when the server restarts.
              restartNeeded: Boolean(uploaded && !currentTls) || (!uploaded && source === "dashboard")
            }
          };
        };
        if (method === "GET") return sendJson(200, describe());
        if (role !== "admin") return sendText(403, "Forbidden: only the administrator can change how apps connect");
        try {
          if (url === "/api/connection" && method === "PUT") {
            writeSettings(config, validateSettings(await readJsonBody()));
            return sendJson(200, describe());
          }
          if (url === "/api/connection/tls" && method === "POST") {
            const remote = req.socket.remoteAddress ?? "";
            const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
            if (!currentTls && !loopback) {
              return sendText(400, "Upload the private key from the server's own machine or over HTTPS: on plain HTTP it would cross the network unencrypted. Or copy the files to the server and start it with --tls-key and --tls-cert.");
            }
            const payload = await readJsonBody();
            checkCertificate(payload.cert, payload.key);
            saveUploadedTls(storagePath, payload.cert, payload.key);
            let applied: "now" | "restart" = "restart";
            if (currentTls && "setSecureContext" in server) {
              (server as https.Server).setSecureContext({ key: payload.key, cert: payload.cert, ...(currentTls.ca ? { ca: currentTls.ca } : {}) });
              currentTls = { ...currentTls, key: payload.key, cert: payload.cert };
              tlsFromUpload = true;
              applied = "now";
            }
            return sendJson(200, { ...describe(), applied });
          }
          if (url === "/api/connection/tls" && method === "DELETE") {
            removeUploadedTls(storagePath);
            return sendJson(200, describe());
          }
        } catch (error: any) {
          return sendText(400, error.message);
        }
        return sendText(405, "Method not allowed");
      }

      // API: Get Allowed Servers List
      if (url === "/api/servers" && method === "GET") {
        try {
          const allowed = config!.listServers().map((server) => {
            const lastHb = activeHeartbeats.get(server.address);
            const isOnline = Boolean(lastHb && (Date.now() - lastHb < 30000));
            const isBlocked = server.status === "blocked";
            return {
              address: server.address,
              status: isBlocked ? "Blocked" : isOnline ? "Online" : "Offline",
              blocked: isBlocked,
              apiKey: role === "admin" ? server.apiKey : "••••••••",
              lastHeartbeat: lastHb ? new Date(lastHb).toISOString() : "Never"
            };
          });
          sendJson(200, allowed);
        } catch (e: any) {
          sendText(500, "Error: " + e.message);
        }
        return;
      }

      if (url.startsWith("/api/servers") && role === "junior") {
        sendText(403, "Forbidden: Junior Developers have read-only access");
        return;
      }

      // API: Add Allowed Server
      if (url === "/api/servers" && method === "POST") {
        try {
          const payload = await readJsonBody();
          if (!payload.address || typeof payload.address !== "string") return sendText(400, "Address is required");
          if (payload.apiKey !== undefined && (typeof payload.apiKey !== "string" || payload.apiKey.length < 8)) {
            return sendText(400, "API key must be a string of at least 8 characters");
          }
          config!.upsertServer(payload.address, { apiKey: payload.apiKey || undefined });
          sendText(200, "OK");
        } catch (e: any) {
          sendText(400, "Error: " + e.message);
        }
        return;
      }

      // API: Remove Allowed Server
      if (url === "/api/servers" && method === "DELETE") {
        try {
          const payload = await readJsonBody();
          if (!payload.address) return sendText(400, "Address is required");
          if (!config!.removeServer(payload.address)) return sendText(404, "Server not found");
          activeHeartbeats.delete(payload.address);
          sendText(200, "OK");
        } catch (e: any) {
          sendText(400, "Error: " + e.message);
        }
        return;
      }

      // API: Toggle Block/Restrict Server
      if (url === "/api/servers/toggle-block" && method === "POST") {
        try {
          const payload = await readJsonBody();
          if (!payload.address) return sendText(400, "Address is required");
          if (!config!.toggleServerBlocked(payload.address)) return sendText(404, "Server not found");
          sendText(200, "OK");
        } catch (e: any) {
          sendText(400, "Error: " + e.message);
        }
        return;
      }

      // API: Reissue API Key
      if (url === "/api/servers/reissue-key" && method === "POST") {
        if (role !== "admin") return sendText(403, "Forbidden: Only Administrators can reissue API keys");
        try {
          const payload = await readJsonBody();
          if (!payload.address) return sendText(400, "Address is required");
          const apiKey = config!.reissueServerKey(payload.address);
          if (!apiKey) return sendText(404, "Server not found");
          sendJson(200, { apiKey });
        } catch (e: any) {
          sendText(400, "Error: " + e.message);
        }
        return;
      }

      if (url.startsWith("/api/subaccounts") && role !== "admin") {
        sendText(403, "Forbidden: Admin access only");
        return;
      }

      // API: Get Sub-accounts
      if (url === "/api/subaccounts" && method === "GET") {
        sendJson(200, config!.listSubaccounts().map((account) => ({
          username: account.username,
          role: account.role,
          createdAt: new Date(account.createdAt).toISOString()
        })));
        return;
      }

      // API: Create Sub-account
      if (url === "/api/subaccounts" && method === "POST") {
        try {
          const { username, password, role: newRole, adminPassword } = await readJsonBody();
          if (!username || !password || !newRole || !adminPassword) return sendText(400, "All fields are required");
          const accountError = validateAccountUsername(username) || validateAccountPassword(password);
          if (accountError || !["junior", "senior"].includes(newRole)) {
            return sendText(400, accountError || "Username, password, or role is invalid");
          }
          if (username === (await getCredentials()).username) return sendText(400, "Username is already used by the admin account");
          if (!(await verifyAdminPassword(adminPassword))) return sendText(401, "Invalid Admin Password. Access Denied.");
          config!.upsertSubaccount(username, hashPassword(password), newRole);
          sendText(200, "OK");
        } catch (e: any) {
          sendText(400, "Error: " + e.message);
        }
        return;
      }

      // API: Delete Sub-account
      if (url === "/api/subaccounts" && method === "DELETE") {
        try {
          const { username, adminPassword } = await readJsonBody();
          if (!username || !adminPassword) return sendText(400, "Username and adminPassword are required");
          if (!(await verifyAdminPassword(adminPassword))) return sendText(401, "Invalid Admin Password. Access Denied.");
          if (!config!.removeSubaccount(username)) return sendText(404, "Sub-account not found");
          sendText(200, "OK");
        } catch (e: any) {
          sendText(400, "Error: " + e.message);
        }
        return;
      }

      // API: Save key-value
      if (url === "/api/keys" && method === "POST") {
        if ((req as any).userRole === "junior") {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: Junior Developers have read-only access");
          return;
        }
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", async () => {
          try {
            const cookies = parseCookies(req.headers.cookie);
            const sessionData = cookies.session ? sessions.get(cookies.session) : null;
            let currentClient = client;
            if (sessionData && sessionData.connectionUri) {
              currentClient = await getClientForSession(sessionData, client);
            }

            const payload = JSON.parse(body);
            if (payload.ttl !== undefined && (!Number.isSafeInteger(payload.ttl) || payload.ttl < 1)) {
              throw new RangeError("ttl must be a whole number of milliseconds, 1 or more");
            }
            const options = payload.ttl === undefined ? undefined : { ttl: payload.ttl };
            // Lists, sets and JSON documents have no write-with-TTL call: set the expiry of the whole key afterwards.
            const expireKey = async () => { if (options) await currentClient.expire(payload.key, options.ttl); };
            if (payload.type === "string") {
              await currentClient.set(payload.key, payload.value, options);
            } else if (payload.type === "hash") {
              await currentClient.hset(payload.name, payload.key, payload.value, options);
            } else if (payload.type === "zset") {
              await currentClient.zset(payload.name, payload.key, payload.score, options);
            } else if (payload.type === "list" || payload.type === "set") {
              if (!Array.isArray(payload.value) || payload.value.length === 0) throw new TypeError(`A ${payload.type} needs at least one item`);
              await currentClient[payload.type === "list" ? "rpush" : "sadd"](payload.key, payload.value);
              await expireKey();
            } else if (payload.type === "json") {
              await currentClient.jsonset(payload.key, payload.value);
              await expireKey();
            } else {
              res.writeHead(400, { "Content-Type": "text/plain" });
              res.end("Invalid type");
              return;
            }
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("OK");
          } catch (e: any) {
            res.writeHead(statusForError(e), { "Content-Type": "text/plain" });
            res.end("Error saving key: " + e.message);
          }
        });
        return;
      }

      // API: Set or remove a key's expiry. `key` is a storage key from GET /api/keys; `ttl` is milliseconds, or null for none.
      if (url === "/api/keys/ttl" && method === "POST") {
        if (role === "junior") return sendJson(403, { error: "Read-only accounts cannot change a TTL" });
        try {
          const { key, ttl } = await readJsonBody();
          const parsed = typeof key === "string" ? parseStorageKey(key) : undefined;
          if (!parsed) return sendJson(400, { error: "Invalid key" });
          if (ttl !== null && (!Number.isSafeInteger(ttl) || ttl < 1)) {
            return sendJson(400, { error: "ttl must be a whole number of milliseconds, 1 or more, or null to keep the key forever" });
          }
          const sessionData = sessions.get(parseCookies(req.headers.cookie).session);
          const target = sessionData?.connectionUri ? await getClientForSession(sessionData, client) : client;
          if (ttl === null) await target.persist(parsed.name);
          else if (!(await target.expire(parsed.name, ttl))) return sendJson(404, { error: "That key no longer exists" });
          sendJson(200, { ttl: await target.ttl(parsed.name) });
        } catch (error: any) {
          sendJson(statusForError(error), { error: error.message });
        }
        return;
      }

      // API: rateLimit() activity with the most refused keys. Not in stats(): it names keys.
      if (url === "/api/ratelimits" && method === "GET") {
        if (dedicatedRemote || sessions.get(parseCookies(req.headers.cookie).session)?.connectionUri) {
          return sendJson(501, { error: "Rate-limit activity is only available on the server that owns the database" });
        }
        try {
          sendJson(200, (client as any).rateLimitActivity());
        } catch (error: any) {
          sendJson(500, { error: error.message });
        }
        return;
      }

      // API: Storage usage, health and engine details of the local database.
      if (url === "/api/storage" && method === "GET") {
        if (dedicatedRemote || sessions.get(parseCookies(req.headers.cookie).session)?.connectionUri) {
          return sendJson(501, { error: "Storage details are only available on the server that owns the database" });
        }
        try {
          const [usage, info, health] = await Promise.all([
            currentUsage(requestUrl.searchParams.get("fresh") === "1"),
            (client as any).info(),
            (client as any).health()
          ]);
          sendJson(200, {
            usage,
            health,
            // Paths on the host are only for the administrator.
            storagePath: role === "admin" ? info.storagePath : undefined,
            disk: info.disk,
            durability: info.durability,
            readOnly: info.readOnly,
            uptimeMs: info.uptimeMs,
            cache: info.cache,
            leveldb: { approximateMemoryUsage: info.leveldb.approximateMemoryUsage, filesPerLevel: info.leveldb.filesPerLevel },
            backups: role === "admin" ? info.backups : undefined
          });
        } catch (error: any) {
          sendJson(500, { error: error.message });
        }
        return;
      }

      // API: The maintenance operations that take no file path, for the admin account.
      if (url === "/api/maintenance" && method === "POST") {
        if (role !== "admin") return sendJson(403, { error: "Administrator role required" });
        if (dedicatedRemote || sessions.get(parseCookies(req.headers.cookie).session)?.connectionUri) {
          return sendJson(501, { error: "Maintenance runs on the server that owns the database" });
        }
        try {
          const { action, repair, readOnly } = await readJsonBody();
          const actions: Record<string, [string, unknown[]]> = {
            compact: ["compact", []],
            check: ["checkIntegrity", [{ repair: repair === true }]],
            readonly: ["setReadOnly", [readOnly]],
            "clear-cache": ["cacheInvalidate", []]
          };
          const chosen = typeof action === "string" && Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : undefined;
          if (!chosen) return sendJson(400, { error: "action must be compact, check, readonly or clear-cache" });
          const result = await callAdminOperation(client, chosen[0], chosen[1]);
          usageReport = undefined;
          sendJson(200, { result: result ?? null });
        } catch (error: any) {
          sendJson(statusForError(error), { error: error.message });
        }
        return;
      }

      // API: Backups on this server and in the connected object storage, for the admin account.
      if (url === "/api/backups" || url === "/api/backups/file") {
        if (role !== "admin") return sendJson(403, { error: "Administrator role required" });
        if (dedicatedRemote || sessions.get(parseCookies(req.headers.cookie).session)?.connectionUri) {
          return sendJson(501, { error: "Backups are managed on the server that owns the database" });
        }
        const name = requestUrl.searchParams.get("name") ?? "";
        try {
          const backups: BackupManager = (client as any).backups();
          if (url === "/api/backups" && method === "GET") {
            sendJson(200, await backups.overview());
          } else if (url === "/api/backups" && method === "POST") {
            const { action, ...input } = await readJsonBody();
            const result = await backups.run(action, input);
            if (action === "restore") usageReport = undefined;
            sendJson(200, { result: result ?? null });
          } else if (url === "/api/backups/file" && method === "GET") {
            const { stream, bytes } = await backups.open(name, requestUrl.searchParams.get("place") === "remote" ? "remote" : "local");
            // open() accepted the name, so it is plain letters, digits, dots and dashes.
            // Streamed as it is, past the compression above.
            res.writeHead = originalWriteHead;
            res.end = originalEnd;
            res.writeHead(200, {
              "Content-Type": "application/octet-stream",
              "Content-Disposition": `attachment; filename="${name}"`,
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              ...(bytes === undefined ? {} : { "Content-Length": bytes })
            });
            await pipeline(stream, res).catch(() => res.destroy());
          } else if (url === "/api/backups/file" && method === "POST") {
            await backups.receive(name, req);
            sendJson(200, { result: null });
          } else {
            sendJson(405, { error: "Method not allowed" });
          }
        } catch (error: any) {
          // Storage services explain their own refusals; those messages are for the admin to act on.
          sendJson(error instanceof BackupBusyError ? 409 : statusForError(error), { error: error?.message ?? "The backup task failed" });
        }
        return;
      }

      // API: Delete key
      if (url === "/api/keys" && method === "DELETE") {
        if ((req as any).userRole === "junior") {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: Junior Developers have read-only access");
          return;
        }
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", async () => {
          try {
            const cookies = parseCookies(req.headers.cookie);
            const sessionData = cookies.session ? sessions.get(cookies.session) : null;
            let currentClient = client;
            if (sessionData && sessionData.connectionUri) {
              currentClient = await getClientForSession(sessionData, client);
            }

            const payload = JSON.parse(body);
            // A storage key from GET /api/keys. A hash or sorted-set row is one
            // field or member; any other row is that type of the key, and only
            // that type (one name may hold, say, a string and a list).
            const parsed = typeof payload.key === "string" ? parseStorageKey(payload.key) : undefined;
            if (!parsed) {
              res.writeHead(400, { "Content-Type": "text/plain" });
              res.end("Invalid key prefix");
              return;
            }
            if (parsed.kind === "h") await currentClient.hdel(parsed.name, parsed.field!);
            else if (parsed.kind === "z") await currentClient.zrem(parsed.name, parsed.field!);
            else await currentClient.del(parsed.name, { type: KIND_TYPE_NAMES[parsed.kind] });
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("OK");
          } catch (e: any) {
            res.writeHead(statusForError(e), { "Content-Type": "text/plain" });
            res.end("Error deleting key: " + e.message);
          }
        });
        return;
      }

      // API: Flush database
      if (url === "/api/flush" && method === "POST") {
        if ((req as any).userRole !== "admin") {
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden: Only Administrators can flush the database");
          return;
        }
        try {
          const cookies = parseCookies(req.headers.cookie);
          const sessionData = cookies.session ? sessions.get(cookies.session) : null;
          let currentClient = client;
          if (sessionData && sessionData.connectionUri) {
            currentClient = await getClientForSession(sessionData, client);
          }

          if (typeof (currentClient as any).flush === "function") {
            await (currentClient as any).flush();
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("OK");
          } else {
            res.writeHead(501, { "Content-Type": "text/plain" });
            res.end("Not implemented for this connection type");
          }
        } catch (e: any) {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("Error flushing db: " + e.message);
        }
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    };

    const server: http.Server | https.Server = tls
      ? https.createServer({
          key: tls.key,
          cert: tls.cert,
          ca: tls.ca,
          requestCert: tls.requestClientCertificate ?? false,
          rejectUnauthorized: tls.rejectUnauthorized ?? true
        }, handler)
      : http.createServer(handler);

    server.listen({ port, ...(host ? { host } : {}) }, () => {
      const bound = server.address();
      resolve({
        port: typeof bound === "object" && bound ? bound.port : port,
        getSetupToken: () => (setupRequired() ? ensureSetupToken() : undefined),
        close: () => {
          for (const stream of eventStreams) stream.end();
          return new Promise<void>((res, rej) => {
            server.close(err => {
              if (err) rej(err);
              else res();
            });
          });
        }
      });
    });

    server.on("error", reject);
  });
}
import { Buffer } from "node:buffer";
