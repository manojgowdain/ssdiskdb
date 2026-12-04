import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type BetterSqlite3 from "better-sqlite3";

/**
 * Configuration and identity storage for a local SSDiskDB database.
 *
 * LevelDB holds data and allows only one process to open a database folder.
 * Accounts, allowed servers, dashboard sessions, and the local control
 * endpoint live in SQLite instead, inside the same folder, so the CLI can
 * manage them while `ssdiskdb start` is running.
 */
export const CONFIG_DB_FILENAME = "ssdiskdb-config.sqlite";
const SCHEMA_VERSION = 1;

export type SubaccountRole = "junior" | "senior";
export type ServerStatus = "allowed" | "blocked";

export interface AdminAccount {
  username: string;
  passwordHash: string;
}

export interface ServerRecord {
  address: string;
  apiKey: string;
  status: ServerStatus;
  registeredAt: number;
}

export interface SubaccountRecord {
  username: string;
  passwordHash: string;
  role: SubaccountRole;
  createdAt: number;
}

export interface SessionRecord {
  username: string;
  role: string;
  expiresAt: number;
}

export interface ControlEndpoint {
  pid: number;
  host: string;
  port: number;
  token: string;
  startedAt: number;
}

export const MIN_PASSWORD_LENGTH = 8;

/** Returns an error message when a dashboard username is unusable, otherwise undefined. */
export function validateAccountUsername(username: unknown): string | undefined {
  if (typeof username !== "string" || username.trim() === "") return "Username is required";
  if (username !== username.trim()) return "Username must not start or end with spaces";
  if (username.length > 64) return "Username must be at most 64 characters";
  if (!/^[A-Za-z0-9._@-]+$/.test(username)) return "Username may only contain letters, digits, '.', '_', '@' and '-'";
  return undefined;
}

/**
 * Checks a remote server's address (its server ID): an IP address, or an ID
 * made of letters, digits, '.', '_' and '-' (at most 128). Anything else is
 * refused, so an ID cannot carry markup or spell another tenant's prefix.
 */
export function validateServerAddress(address: unknown): string {
  if (typeof address !== "string" || address === "") throw new TypeError("Server address is required");
  if (address.toLowerCase() === "local") throw new TypeError("'Local' is a reserved server ID");
  if (net.isIP(address) !== 0 || /^[A-Za-z0-9._-]{1,128}$/.test(address)) return address;
  throw new TypeError("Server address must be an IP address or an ID of letters, digits, '.', '_' or '-' (at most 128)");
}

/** Returns an error message when a new password is too weak, otherwise undefined. */
export function validateAccountPassword(password: unknown): string | undefined {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (password.length > 1024) return "Password must be at most 1024 characters";
  return undefined;
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;

/** A salted scrypt hash: `scrypt$N$r$p$<salt base64>$<hash base64>`. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return ["scrypt", SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("base64"), hash.toString("base64")].join("$");
}

/**
 * Checks a password against a stored hash: the scrypt format above, or the
 * unsalted SHA-256 hex that versions before 0.4 stored. `needsRehash` is set
 * when the password matched but the hash should be replaced by hashPassword().
 */
export function verifyPassword(password: string, stored: string): { ok: boolean; needsRehash: boolean } {
  const fail = { ok: false, needsRehash: false };
  if (typeof password !== "string" || typeof stored !== "string" || stored === "") return fail;
  if (/^[0-9a-f]{64}$/i.test(stored)) {
    const actual = crypto.createHash("sha256").update(password).digest();
    const ok = crypto.timingSafeEqual(actual, Buffer.from(stored, "hex"));
    return { ok, needsRehash: ok };
  }
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return fail;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  // Bounds keep a tampered hash from making a sign-in allocate much memory:
  // scrypt needs 128 * N * r bytes, capped here at 64 MiB (4x today's cost).
  if (![N, r, p].every(Number.isSafeInteger) || N < 2 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16 ||
    128 * N * r > SCRYPT_MAX_MEMORY) {
    return fail;
  }
  const salt = Buffer.from(parts[4], "base64");
  const expected = Buffer.from(parts[5], "base64");
  if (salt.length < 8 || expected.length < 16 || expected.length > 128) return fail;
  const actual = crypto.scryptSync(password, salt, expected.length, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
  const ok = crypto.timingSafeEqual(actual, expected);
  return { ok, needsRehash: ok && (N !== SCRYPT_N || r !== SCRYPT_R || p !== SCRYPT_P) };
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

let sqliteModule: any;
async function loadSqlite(): Promise<typeof BetterSqlite3> {
  if (!sqliteModule) {
    const loaded: any = await import("better-sqlite3");
    sqliteModule = loaded.default ?? loaded;
  }
  return sqliteModule;
}

export class ConfigStore {
  readonly filePath: string;
  private readonly db: BetterSqlite3.Database;

  private constructor(filePath: string, db: BetterSqlite3.Database) {
    this.filePath = filePath;
    this.db = db;
  }

  static configPathFor(storagePath: string): string {
    return path.join(storagePath, CONFIG_DB_FILENAME);
  }

  /** Opens (creating if needed) the configuration database for a LevelDB folder. */
  static async open(storagePath: string): Promise<ConfigStore> {
    const Database = await loadSqlite();
    fs.mkdirSync(storagePath, { recursive: true });
    const filePath = ConfigStore.configPathFor(storagePath);
    const db = new Database(filePath);
    try {
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 5000");
      db.pragma("foreign_keys = ON");
      ConfigStore.migrate(db);
    } catch (error) {
      db.close();
      throw error;
    }
    if (process.platform !== "win32") {
      try { fs.chmodSync(filePath, 0o600); } catch { /* best effort */ }
    }
    return new ConfigStore(filePath, db);
  }

  private static migrate(db: BetterSqlite3.Database): void {
    const version = db.pragma("user_version", { simple: true }) as number;
    if (version > SCHEMA_VERSION) {
      throw new Error(`Configuration database ${version} is newer than this SSDiskDB version supports (${SCHEMA_VERSION})`);
    }
    if (version === SCHEMA_VERSION) return;
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_account (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS subaccounts (
        username TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('junior', 'senior')),
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS servers (
        address TEXT PRIMARY KEY,
        api_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('allowed', 'blocked')),
        registered_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        role TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions (expires_at);
      CREATE TABLE IF NOT EXISTS control_endpoint (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        pid INTEGER NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        token TEXT NOT NULL,
        started_at INTEGER NOT NULL
      );
    `);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ---- Admin account -------------------------------------------------------

  getAdmin(): AdminAccount | undefined {
    const row = this.db.prepare("SELECT username, password_hash FROM admin_account WHERE id = 1").get() as
      { username: string; password_hash: string } | undefined;
    return row ? { username: row.username, passwordHash: row.password_hash } : undefined;
  }

  /** Creates or replaces the admin account. */
  setAdmin(username: string, passwordHash: string): "created" | "updated" {
    const existed = this.getAdmin() !== undefined;
    this.db.prepare(`
      INSERT INTO admin_account (id, username, password_hash, updated_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET username = excluded.username, password_hash = excluded.password_hash, updated_at = excluded.updated_at
    `).run(username, passwordHash, Date.now());
    return existed ? "updated" : "created";
  }

  /** Creates the admin account only when none exists. Returns true if this call created it. */
  createAdminIfAbsent(username: string, passwordHash: string): boolean {
    const result = this.db.prepare(
      "INSERT INTO admin_account (id, username, password_hash, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING"
    ).run(username, passwordHash, Date.now());
    return result.changes === 1;
  }

  // ---- Allowed remote servers ---------------------------------------------

  private static toServer(row: any): ServerRecord {
    return { address: row.address, apiKey: row.api_key, status: row.status, registeredAt: row.registered_at };
  }

  getServer(address: string): ServerRecord | undefined {
    const row = this.db.prepare("SELECT * FROM servers WHERE address = ?").get(address);
    return row ? ConfigStore.toServer(row) : undefined;
  }

  listServers(): ServerRecord[] {
    return this.db.prepare("SELECT * FROM servers ORDER BY address").all().map(ConfigStore.toServer);
  }

  /**
   * Registers or updates a remote server. `legacy` is only for importing a
   * server an older version already registered: its address is kept even if
   * today's format check would refuse it (namespaces are encoded either way).
   */
  upsertServer(address: string, options: { apiKey?: string; status?: ServerStatus; registeredAt?: number; legacy?: boolean } = {}): ServerRecord {
    if (options.legacy) {
      if (typeof address !== "string" || address === "") throw new TypeError("Server address is required");
      if (address.toLowerCase() === "local") throw new TypeError("'Local' is a reserved server ID");
    } else {
      validateServerAddress(address);
    }
    const apiKey = options.apiKey || "ssdb_" + crypto.randomBytes(16).toString("hex");
    const status = options.status ?? "allowed";
    if (status !== "allowed" && status !== "blocked") throw new TypeError("Server status must be 'allowed' or 'blocked'");
    this.db.prepare(`
      INSERT INTO servers (address, api_key, status, registered_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET api_key = excluded.api_key, status = excluded.status
    `).run(address, apiKey, status, options.registeredAt ?? Date.now());
    return this.getServer(address)!;
  }

  removeServer(address: string): boolean {
    return this.db.prepare("DELETE FROM servers WHERE address = ?").run(address).changes === 1;
  }

  toggleServerBlocked(address: string): ServerRecord | undefined {
    const result = this.db.prepare(
      "UPDATE servers SET status = CASE status WHEN 'blocked' THEN 'allowed' ELSE 'blocked' END WHERE address = ?"
    ).run(address);
    return result.changes === 1 ? this.getServer(address) : undefined;
  }

  reissueServerKey(address: string): string | undefined {
    const apiKey = "ssdb_" + crypto.randomBytes(16).toString("hex");
    const result = this.db.prepare("UPDATE servers SET api_key = ? WHERE address = ?").run(apiKey, address);
    return result.changes === 1 ? apiKey : undefined;
  }

  // ---- Dashboard sub-accounts ---------------------------------------------

  private static toSubaccount(row: any): SubaccountRecord {
    return { username: row.username, passwordHash: row.password_hash, role: row.role, createdAt: row.created_at };
  }

  getSubaccount(username: string): SubaccountRecord | undefined {
    const row = this.db.prepare("SELECT * FROM subaccounts WHERE username = ?").get(username);
    return row ? ConfigStore.toSubaccount(row) : undefined;
  }

  listSubaccounts(): SubaccountRecord[] {
    return this.db.prepare("SELECT * FROM subaccounts ORDER BY username").all().map(ConfigStore.toSubaccount);
  }

  upsertSubaccount(username: string, passwordHash: string, role: SubaccountRole, createdAt: number = Date.now()): void {
    if (role !== "junior" && role !== "senior") throw new TypeError("Role must be 'junior' or 'senior'");
    this.db.prepare(`
      INSERT INTO subaccounts (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role
    `).run(username, passwordHash, role, createdAt);
  }

  removeSubaccount(username: string): boolean {
    const removed = this.db.prepare("DELETE FROM subaccounts WHERE username = ?").run(username).changes === 1;
    if (removed) this.db.prepare("DELETE FROM sessions WHERE username = ? AND role <> 'admin'").run(username);
    return removed;
  }

  // ---- Dashboard sessions (tokens are stored hashed) -----------------------

  createSession(token: string, session: SessionRecord): void {
    this.db.prepare("INSERT INTO sessions (token_hash, username, role, expires_at) VALUES (?, ?, ?, ?)")
      .run(hashToken(token), session.username, session.role, session.expiresAt);
  }

  getSession(token: string): SessionRecord | undefined {
    const row = this.db.prepare("SELECT username, role, expires_at FROM sessions WHERE token_hash = ?").get(hashToken(token)) as
      { username: string; role: string; expires_at: number } | undefined;
    if (!row) return undefined;
    if (row.expires_at <= Date.now()) {
      this.deleteSession(token);
      return undefined;
    }
    return { username: row.username, role: row.role, expiresAt: row.expires_at };
  }

  deleteSession(token: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }

  pruneExpiredSessions(now: number = Date.now()): number {
    return this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now).changes;
  }

  // ---- Local control endpoint of a running server --------------------------

  setControlEndpoint(endpoint: ControlEndpoint): void {
    this.db.prepare(`
      INSERT INTO control_endpoint (id, pid, host, port, token, started_at) VALUES (1, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET pid = excluded.pid, host = excluded.host, port = excluded.port, token = excluded.token, started_at = excluded.started_at
    `).run(endpoint.pid, endpoint.host, endpoint.port, endpoint.token, endpoint.startedAt);
  }

  getControlEndpoint(): ControlEndpoint | undefined {
    const row = this.db.prepare("SELECT pid, host, port, token, started_at FROM control_endpoint WHERE id = 1").get() as any;
    return row ? { pid: row.pid, host: row.host, port: row.port, token: row.token, startedAt: row.started_at } : undefined;
  }

  clearControlEndpoint(token: string): void {
    this.db.prepare("DELETE FROM control_endpoint WHERE id = 1 AND token = ?").run(token);
  }
}
