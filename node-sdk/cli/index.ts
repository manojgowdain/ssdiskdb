#!/usr/bin/env node
import { connect } from "../core/index.ts";
import type { SSDiskDBClient } from "../core/index.ts";
import readline from "node:readline";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { verifyBackup as verifyBackupFile } from "../core/backup.ts";
import { callAdminOperation } from "../core/service.ts";
import { RespClient } from "../core/resp/client.ts";
import {
  ConflictPolicy,
  MigrationTarget,
  NativeMigrationTarget,
  RedisSource,
  RespMigrationTarget,
  analyzeRedisCommands,
  migrateRedis,
  verifyRedisMigration
} from "../core/migrate/redis.ts";
import { DATA_OPERATIONS, getDataOperation } from "../core/operation-catalog.ts";
import {
  CONFIG_DB_FILENAME,
  ConfigStore,
  hashPassword,
  verifyPassword,
  validateAccountPassword,
  validateAccountUsername
} from "../core/config-store.ts";
import { callControl, isLevelLockedError, isProcessAlive } from "../core/control.ts";
import { runServiceCommand, servicePath } from "./service.ts";
import { formatUsage } from "./usage.ts";
import { readUploadedTls } from "../dashboard/connection.ts";
import { runBackupsCommand } from "./backups.ts";

/**
 * The version in this package's package.json. Starts from the compiled CLI's
 * own folder (dist/<format>/cli) and walks up to the package root. The script
 * path is resolved through symlinks, because a global npm install runs the CLI
 * through a bin link that lives elsewhere.
 */
function getPackageVersion(): string {
  try {
    const scriptPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
    let dir = typeof __dirname === "string" ? __dirname : scriptPath ? dirname(scriptPath) : process.cwd();
    for (let depth = 0; depth < 6; depth++) {
      const candidate = join(dir, "package.json");
      if (existsSync(candidate)) {
        const pkg = JSON.parse(readFileSync(candidate, "utf8"));
        if (pkg.name === "@manojgowdain/ssdiskdb" && typeof pkg.version === "string") return pkg.version;
      }
      dir = dirname(dir);
    }
  } catch {
    // Fall through to the unknown version.
  }
  return "0.0.0";
}

function printHelp() {
  console.log(`
SSDiskDB CLI - Persistent Storage. Intelligent Caching.

Usage:
  ssdiskdb <command> [options]

Commands:
  start           Starts the local database and web dashboard, or connects as a remote client
  service         Runs the server in the background and after reboots (see 'ssdiskdb service --help')
  usage           Shows what takes up storage and when it expires
  backups         Manages backups, their schedule and copies in S3, R2 or similar (see 'ssdiskdb backups --help')
  credentials     Creates or updates the dashboard admin account
  server          Manages the allowed remote servers list (API keys)
  subaccount      Manages dashboard sub-accounts (junior / senior developers)
  db              Lists and runs supported data API operations
  ttl             Reads a key's remaining TTL in milliseconds
  expire          Sets a key's TTL in milliseconds
  persist         Removes a key's expiration

First run:
  A new database has no admin account. Create one before signing in to the dashboard:
    ssdiskdb credentials --username <name> --password <password>
  or open the one-time setup link that 'ssdiskdb start' prints.

Running alongside the server:
  Account, server and sub-account commands use the database folder's SQLite
  configuration file, and data commands (db call, ttl, expire, persist) are
  forwarded to a running 'ssdiskdb start' for the same --path. You can use the
  CLI and the dashboard at the same time.

Options for 'start':
  --port <port>     Port to run the dashboard on (default: 8971)
  --path <path>     Path to the database folder (default: ./ssdb-local-db; other commands
                    use the background service's folder when there is no ./ssdb-local-db)
  --host <address>  Address the dashboard and gRPC listen on (default: 0.0.0.0, every interface;
                    127.0.0.1 accepts this computer only; or SSDISKDB_HOST)
  --remote <url>    Connect as a remote client to the specified central server URL
  --grpc <target>   Connect to the gRPC server at host:port (primary remote transport)
  --apiKey <key>    API key for remote client connection
  --serverId <id>   Server ID for remote client connection
  --grpc-port <n>   Local gRPC server port (default: 8972)
  --cache <n>       Keep up to n hot records in an in-memory LRU cache (or SSDISKDB_CACHE_ENTRIES; default: off)
  --resp-port <n>   Port for Redis clients, RESP2 and RESP3 (default: off; on with a service)
  --resp-host <h>   RESP bind address (default: 127.0.0.1)
  --resp-password <pw> RESP password (or SSDISKDB_RESP_PASSWORD)
  --tls-key <file>  TLS private-key PEM file: serves the dashboard over HTTPS and gRPC over TLS
  --tls-cert <file> TLS certificate PEM file (both, or SSDISKDB_TLS_KEY and SSDISKDB_TLS_CERT)
  --resp-key <file> RESP TLS private-key PEM file
  --resp-cert <file> RESP TLS certificate PEM file
  --resp-ca <file>  RESP client CA PEM file (for mutual TLS)
  --durability <m>  async (default) or sync: fsync every write to survive power loss
  --read-only       Reject all client writes
  --cache-policy <p> lru (default) or lfu, with --cache
  --cache-max-bytes <n> Also bound the cache by approximate bytes
  --backup-dir <dir> --backup-interval <minutes> [--backup-keep <n>]
                    Scheduled backups (encrypted when SSDISKDB_BACKUP_PASSPHRASE is set)

Maintenance (local database at --path; forwarded to a running server):
  info [--count-keys]             Disk, cache, latency and LevelDB statistics
  usage [--top <n>]               Size by type, namespace and key, expiry and files on disk
  health                          Storage, disk and TTL checks (exit 1 unless ok)
  check [--repair]                Verify records and indexes; --repair fixes indexes
  compact                         Compact LevelDB (reclaims space)
  readonly <on|off>               Toggle read-only mode on the running server
  repair                          LevelDB RepairDB on a stopped database
  backup <file> [--encrypt] [--no-compress]
                                  Consistent point-in-time backup
  restore <file> --yes [--merge]  Verify, then restore a backup
  verify <file>                   Check a backup's checksum (and content with a passphrase)
  export <file.jsonl>             Readable JSON Lines export
  import <file.jsonl> --yes [--replace]
  scan [substring] [--type <t>] [--limit <n>] [--cursor <c>]
                                  Prints storage keys with their type prefix (s:, h:, z:, l:, ...)

Redis migration (source/target URLs may also come from SSDISKDB_MIGRATE_SOURCE / SSDISKDB_MIGRATE_TARGET):
  migrate commands --source redis://host:6379
                                  List the commands your Redis has served and which SSDiskDB lacks
  migrate redis --source <url> [--target redis://host:port | --path <db-folder>]
        [--dry-run] [--on-conflict skip|overwrite|fail] [--match <glob>] [--batch <n>]
        [--retries <n>] [--verify] [--report <file.json>]
                                  Copy strings, hashes, lists, sets and sorted sets with their TTLs
  migrate verify --source <url> [--target <url> | --path <db-folder>] [--ttl-tolerance <ms>]
                                  Compare every key: presence, type, value and expiry
  Backup passphrases come from SSDISKDB_BACKUP_PASSPHRASE or --passphrase-file <file>.

Options for 'credentials':
  --username <un>  Admin username (required, no ':')
  --password <pw>  Admin password (required, at least 8 characters)
  --path <path>    Path to the database folder (default: ./ssdb-local-db)

Options for 'server':
  add <address> [key]  Add an IP, Domain, or Server ID to allowed list (optionally specify custom API key)
  remove <address>     Remove an IP or Domain from allowed list
  list [--show-keys]  List all allowed servers and status (API keys shortened unless --show-keys)
  --path <path>        Path to the database folder (default: ./ssdb-local-db)

Options for 'subaccount':
  create --username <un> --password <pw> [--role <role>]  Create a new sub-account (role: junior or senior)
  remove <username>                                        Remove a sub-account
  list                                                     List all sub-accounts
  --path <path>                                            Path to the database folder (default: ./ssdb-local-db)

Options for 'db':
  methods                                                   Lists supported data operations
  call <method> <JSON-array> [--yes]                       Calls a data method with JSON arguments
  --remote <url> --apiKey <key> --serverId <id>             Call an authorized HTTP server
  --grpc <target> --apiKey <key> --serverId <id>            Call an authorized gRPC server
  --path <path>                                            Path to the database folder (default: ./ssdb-local-db)

Options for 'ttl', 'expire' and 'persist':
  ttl <key> | expire <key> <milliseconds> | persist <key>
  --path <path>, or --remote/--grpc with --apiKey and --serverId, as for 'db call'

Examples:
  npx ssdiskdb credentials --username admin --password 'a-long-secret'
  npx ssdiskdb start --port 8971
  npx ssdiskdb start --remote http://localhost:8971 --apiKey mykey --serverId client-a
  npx ssdiskdb start --grpc localhost:8972 --apiKey mykey --serverId client-a
  npx ssdiskdb server add 10.0.0.5 my_custom_key
  npx ssdiskdb server list
  npx ssdiskdb subaccount create --username junior_dev --password 'junior-pass' --role junior
  npx ssdiskdb subaccount list
  npx ssdiskdb db call set '["session","active"]'
  npx ssdiskdb db call hset '["profile","role","admin"]'
  `);
}

function installShutdownHandler(client: { close(): Promise<void> }, label: string) {
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${label}`);
    try {
      await client.close();
      process.exit(0);
    } catch (error: any) {
      console.error("Shutdown failed:", error.message);
      process.exit(1);
    }
  };
  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
}

function promptPassword(query: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    rl.question(query, (answer) => {
      rl.close();
      resolve(answer);
    });
    // On end of input, answer "" instead of hanging. Deferred because readline
    // emits "close" just before delivering a final piped line.
    rl.on("close", () => setImmediate(() => resolve("")));
  });
}

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

/**
 * The arguments that are not flags: `--name` tokens are skipped, and so is
 * the token after any flag listed in `flagsWithValues`.
 */
export function positionalArgs(args: string[], flagsWithValues: string[]): string[] {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      if (flagsWithValues.includes(args[i])) i++;
      continue;
    }
    positional.push(args[i]);
  }
  return positional;
}

function isConnectionUri(value: string): boolean {
  return /^ssdiskdb(\+grpc)?(\+encry)?:\/\//.test(value);
}

/**
 * Opens the database folder's configuration store. When no other process holds
 * the folder, LevelDB is opened briefly first so settings from older versions
 * are imported; otherwise the running server has already done that.
 */
async function withConfig<T>(dbPath: string, fn: (config: ConfigStore) => Promise<T> | T): Promise<T> {
  let client: SSDiskDBClient | undefined;
  try {
    client = await connect({ storagePath: dbPath });
  } catch (error) {
    if (!isLevelLockedError(error)) throw error;
  }
  if (client) {
    try {
      return await fn((client as any).config as ConfigStore);
    } finally {
      await client.close();
    }
  }
  const config = await ConfigStore.open(dbPath);
  try {
    return await fn(config);
  } finally {
    config.close();
  }
}

/**
 * Runs a data operation on a local database folder. If `ssdiskdb start` already
 * has the folder open, the call is forwarded to that process.
 */
async function runLocalOperation(dbPath: string, method: string, args: unknown[], confirmed: boolean): Promise<unknown> {
  let client: SSDiskDBClient;
  try {
    client = await connect({ storagePath: dbPath });
  } catch (error) {
    if (!isLevelLockedError(error)) throw error;
    const config = await ConfigStore.open(dbPath);
    let endpoint;
    try {
      endpoint = config.getControlEndpoint();
    } finally {
      config.close();
    }
    if (!endpoint || !isProcessAlive(endpoint.pid)) {
      throw new Error(
        `The database at ${dbPath} is open in another process that does not accept CLI commands. ` +
        "Stop that process, or run the database with 'ssdiskdb start'."
      );
    }
    return callControl(endpoint, method, args, confirmed);
  }
  try {
    const fn = Reflect.get(client, method);
    if (typeof fn !== "function") throw new Error(`Operation ${method} is unavailable on this client`);
    return await Reflect.apply(fn, client, args);
  } finally {
    await client.close();
  }
}

async function requireAdmin(config: ConfigStore) {
  const admin = config.getAdmin();
  if (!admin) {
    fail("No admin account exists. Create it first: ssdiskdb credentials --username <name> --password <password>");
  }
  const adminPass = await promptPassword("Enter Admin Password to verify: ");
  if (!adminPass) fail("Admin password verification required.");
  if (!verifyPassword(adminPass, admin.passwordHash).ok) fail("Invalid Admin Password. Operation aborted.");
}

const MAINTENANCE_COMMANDS = ["info", "usage", "health", "check", "compact", "readonly", "repair", "backup", "restore", "verify", "export", "import", "scan"];
const MAINTENANCE_VALUE_FLAGS = ["--limit", "--top", "--type", "--cursor", "--passphrase-file"];

function resolvePath(file: string): string {
  return resolve(process.cwd(), file);
}

/**
 * The backup passphrase: from --passphrase-file <file> or the
 * SSDISKDB_BACKUP_PASSPHRASE environment variable (never a command-line
 * argument, which other users could see in the process list).
 */
function backupPassphrase(required: boolean): string | undefined {
  const args = process.argv.slice(2);
  const fileIndex = args.indexOf("--passphrase-file");
  if (fileIndex >= 0 && args[fileIndex + 1]) return readFileSync(args[fileIndex + 1], "utf8").replace(/\r?\n$/, "");
  const fromEnv = process.env.SSDISKDB_BACKUP_PASSPHRASE;
  if (fromEnv) return fromEnv;
  if (required) fail("--encrypt needs a passphrase: set SSDISKDB_BACKUP_PASSPHRASE or pass --passphrase-file <file>");
  return undefined;
}

/**
 * Runs a maintenance operation on a local database folder: directly when no
 * process holds it, else through the running server's control channel.
 * `runningOnly` refuses to open the folder itself (the operation only makes
 * sense for a running server, such as read-only mode).
 */
async function runAdminOperation(dbPath: string, method: string, args: unknown[], confirmed = false, runningOnly = false): Promise<unknown> {
  const endpoint = await runningEndpoint(dbPath);
  if (endpoint) return callControl(endpoint, method, args, confirmed, true);
  if (runningOnly) throw new Error(`No running 'ssdiskdb start' found for ${dbPath}`);
  let client: SSDiskDBClient;
  try {
    client = await connect({ storagePath: dbPath });
  } catch (error) {
    if (isLevelLockedError(error)) {
      throw new Error(`The database at ${dbPath} is open in another process that does not accept CLI commands.`);
    }
    throw error;
  }
  try {
    return await callAdminOperation(client, method, args, confirmed);
  } finally {
    await client.close();
  }
}

/** The control endpoint of a live server for `dbPath`, if there is one. */
async function runningEndpoint(dbPath: string) {
  if (!existsSync(join(dbPath, CONFIG_DB_FILENAME))) return undefined;
  const config = await ConfigStore.open(dbPath);
  try {
    const endpoint = config.getControlEndpoint();
    return endpoint && isProcessAlive(endpoint.pid) ? endpoint : undefined;
  } finally {
    config.close();
  }
}

/** Runs LevelDB's RepairDB on a closed database folder. */
async function repairDatabase(dbPath: string): Promise<void> {
  if (!existsSync(dbPath)) throw new Error(`No database folder at ${dbPath}`);
  if (await runningEndpoint(dbPath)) throw new Error("Stop the running server before repairing the database");
  const { Level } = await import("level");
  await (Level as any).repair(dbPath);
}

/** A migration target for the local database folder (direct, or through its running server). */
async function nativeTarget(dbPath: string): Promise<MigrationTarget> {
  const endpoint = await runningEndpoint(dbPath);
  if (endpoint) {
    return new NativeMigrationTarget((method, args) => callControl(endpoint, method, args, true), `ssdiskdb at ${dbPath} (running server)`);
  }
  const client = await connect({ storagePath: dbPath });
  return new NativeMigrationTarget(
    (method, args) => (client as any)[method](...args),
    `ssdiskdb at ${dbPath}`,
    () => client.close()
  );
}

function printVerification(report: { ok: boolean; sourceKeys: number; targetKeys: number; checked: number; matched: number; counts: Record<string, number>; missing: string[]; typeMismatch: any[]; valueMismatch: any[]; ttlMismatch: any[] }): void {
  console.log(`Verification: ${report.ok ? "OK" : "DIFFERENCES FOUND"} - source keys ${report.sourceKeys}, target keys ${report.targetKeys}, checked ${report.checked}, matched ${report.matched}`);
  console.log(`  missing ${report.counts.missing} | type mismatch ${report.counts.typeMismatch} | value mismatch ${report.counts.valueMismatch} | ttl mismatch ${report.counts.ttlMismatch} | unsupported ${report.counts.unsupported}`);
  for (const key of report.missing.slice(0, 10)) console.log(`  missing: ${key}`);
  for (const item of report.valueMismatch.slice(0, 10)) console.log(`  differs: ${item.key}: ${item.detail}`);
  for (const item of report.typeMismatch.slice(0, 10)) console.log(`  type: ${item.key}: ${item.source} -> ${item.target}`);
  for (const item of report.ttlMismatch.slice(0, 10)) console.log(`  ttl: ${item.key}: ${item.sourceTtlMs} -> ${item.targetTtlMs} ms`);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (command === "--version" || command === "-v" || command === "version") {
    console.log(`ssdiskdb ${getPackageVersion()}`);
    process.exit(0);
  }

  if (!command || command === "--help" || command === "-h" || command === "help") {
    printHelp();
    process.exit(0);
  }

  // Every command but these two shows the general help for --help, rather than running.
  if (command !== "service" && command !== "backups" && (args.includes("--help") || args.includes("-h"))) {
    printHelp();
    process.exit(0);
  }

  if (command === "service") {
    try {
      process.exit(await runServiceCommand(args.slice(1)));
    } catch (error: any) {
      fail(error?.message ?? String(error));
    }
  }

  // Helper to parse flag arguments
  const getFlagValue = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    if (idx !== -1 && idx + 1 < args.length) {
      return args[idx + 1];
    }
    return undefined;
  };

  // Without --path, commands other than 'start' talk to the background service unless this folder has its own database.
  const defaultPath = "./ssdb-local-db";
  const dbPath = getFlagValue("--path") || process.env.SSDISKDB_DATA_DIR
    || (command !== "start" && !existsSync(defaultPath) ? servicePath() : undefined) || defaultPath;

  // Flags that take a value, so the value is not mistaken for a positional argument.
  const VALUE_FLAGS = ["--path", "--uri", "--remote", "--remoteUrl", "--grpc", "--apiKey", "--api-key", "--serverId", "--server-id"];

  /**
   * Runs one catalog operation where the flags point: a connection URI,
   * --remote or --grpc (with --apiKey and --serverId), else the local
   * database at --path (forwarded to its running server if there is one).
   */
  const runDataOperation = async (name: string, operationArgs: unknown[], confirmed: boolean): Promise<unknown> => {
    const connectionUri = getFlagValue("--uri") || args.find(isConnectionUri);
    const remoteUrl = getFlagValue("--remote") || getFlagValue("--remoteUrl");
    const grpcTarget = getFlagValue("--grpc");
    const apiKey = getFlagValue("--apiKey") || getFlagValue("--api-key");
    const serverId = getFlagValue("--serverId") || getFlagValue("--server-id");
    if (!connectionUri && !grpcTarget && !remoteUrl) return runLocalOperation(dbPath, name, operationArgs, confirmed);
    let client: SSDiskDBClient;
    if (connectionUri) {
      client = await connect(connectionUri);
    } else {
      if (!apiKey || !serverId) {
        throw new Error("Remote database calls require both --apiKey and --serverId");
      }
      client = grpcTarget
        ? await connect({ grpcTarget, apiKey, serverId })
        : await connect({ remoteUrl, apiKey, serverId });
    }
    try {
      const method = Reflect.get(client, name);
      if (typeof method !== "function") {
        throw new Error(`Operation ${name} is unavailable on this client`);
      }
      return await Reflect.apply(method, client, operationArgs);
    } finally {
      await client.close();
    }
  };

  if (command === "start") {
    let connectionUri = getFlagValue("--uri");
    if (!connectionUri) {
      const positional = args.find(isConnectionUri);
      if (positional) {
        connectionUri = positional;
      }
    }

    if (connectionUri) {
      const portStr = getFlagValue("--port") || "8971";
      const port = parseInt(portStr, 10);
      if (isNaN(port)) {
        console.error("Error: Invalid port specified");
        process.exit(1);
      }
      console.log(`Connecting to remote SSDiskDB server via URI: ${connectionUri}...`);
      try {
        const client = await connect(connectionUri, {
          startDashboard: true,
          dashboardPort: port
        });
        console.log(`Connected successfully in remote client mode.`);
        console.log(`Dashboard is running at: http://localhost:${port} (dedicated remote console)`);
        console.log(`Press Ctrl+C to disconnect...`);

        installShutdownHandler(client, "Disconnecting...");
      } catch (err: any) {
        console.error("Failed to connect to remote server:", err.message);
        process.exit(1);
      }
    } else {
      const remoteUrl = getFlagValue("--remote") || getFlagValue("--remoteUrl");
      const grpcTarget = getFlagValue("--grpc");
      const apiKey = getFlagValue("--apiKey") || getFlagValue("--api-key");
      const serverId = getFlagValue("--serverId") || getFlagValue("--server-id");

      if (grpcTarget) {
        if (!apiKey || !serverId) {
          console.error("Error: Both --apiKey and --serverId are required for gRPC client connection.");
          process.exit(1);
        }
        console.log(`Connecting to gRPC SSDiskDB server at ${grpcTarget}...`);
        try {
          const client = await connect({ grpcTarget, apiKey, serverId });
          console.log(`Connected successfully over gRPC.`);
          console.log(`Server ID: ${serverId}`);
          console.log(`Press Ctrl+C to disconnect...`);
          installShutdownHandler(client, "Disconnecting...");
        } catch (err: any) {
          console.error("Failed to connect to gRPC server:", err.message);
          process.exit(1);
        }
      } else if (remoteUrl) {
        if (!apiKey || !serverId) {
          console.error("Error: Both --apiKey and --serverId are required for remote client connection.");
          process.exit(1);
        }
        console.log(`Connecting to remote SSDiskDB server at ${remoteUrl}...`);
        try {
          const client = await connect({
            remoteUrl,
            apiKey,
            serverId
          });
          console.log(`Connected successfully in remote client mode.`);
          console.log(`Server ID: ${serverId}`);
          console.log(`Press Ctrl+C to disconnect...`);

          installShutdownHandler(client, "Disconnecting...");
        } catch (err: any) {
          console.error("Failed to connect to remote server:", err.message);
          process.exit(1);
        }
      } else {
        const portStr = getFlagValue("--port") || process.env.SSDISKDB_PORT || "8971";
        const port = parseInt(portStr, 10);
        if (isNaN(port)) {
          console.error("Error: Invalid port specified");
          process.exit(1);
        }

        // --cache <entries> (or SSDISKDB_CACHE_ENTRIES, for Docker) keeps up to that many hot records in RAM.
        const cacheValue = getFlagValue("--cache") ?? process.env.SSDISKDB_CACHE_ENTRIES;
        const cacheEntries = cacheValue ? Number(cacheValue) : undefined;
        if (cacheEntries !== undefined && (!Number.isSafeInteger(cacheEntries) || cacheEntries < 1)) {
          console.error(`--cache must be a whole number of entries, 1 or more (got "${cacheValue}")`);
          process.exit(1);
        }

        console.log(`Initializing SSDiskDB in local mode...`);
        console.log(`Database directory: ${dbPath}`);
        console.log(cacheEntries
          ? `LRU cache: up to ${cacheEntries} entries in RAM`
          : "LRU cache: off (start with --cache <entries> to keep hot keys in RAM)");

        const numberFlag = (flag: string, env?: string): number | undefined => {
          const raw = getFlagValue(flag) ?? (env ? process.env[env] : undefined);
          if (raw === undefined) return undefined;
          const value = Number(raw);
          if (!Number.isSafeInteger(value) || value < 1) fail(`${flag} must be a whole number, 1 or more (got "${raw}")`);
          return value;
        };
        const durability = (getFlagValue("--durability") ?? process.env.SSDISKDB_DURABILITY ?? "async") as "async" | "sync";
        if (durability !== "async" && durability !== "sync") fail("--durability must be 'async' or 'sync'");
        const cachePolicy = getFlagValue("--cache-policy") ?? process.env.SSDISKDB_CACHE_POLICY;
        if (cachePolicy !== undefined && cachePolicy !== "lru" && cachePolicy !== "lfu") fail("--cache-policy must be 'lru' or 'lfu'");
        const cacheMaxBytes = numberFlag("--cache-max-bytes", "SSDISKDB_CACHE_MAX_BYTES");
        const backupDir = getFlagValue("--backup-dir") ?? process.env.SSDISKDB_BACKUP_DIR;
        const backupMinutes = numberFlag("--backup-interval", "SSDISKDB_BACKUP_INTERVAL_MINUTES");
        const backupKeep = numberFlag("--backup-keep", "SSDISKDB_BACKUP_KEEP");
        if ((backupDir === undefined) !== (backupMinutes === undefined)) fail("--backup-dir and --backup-interval <minutes> go together");
        console.log(`Write durability: ${durability}${durability === "async" ? " (survives process crashes; use --durability sync to survive power loss)" : ""}`);
        if (backupDir) console.log(`Scheduled backups: every ${backupMinutes} min to ${backupDir}${backupKeep ? `, keeping ${backupKeep}` : ""}`);

        let client: SSDiskDBClient;
        try {
          client = await connect({
            storagePath: dbPath,
            storage: { durability, readOnly: args.includes("--read-only") },
            ...(cacheEntries ? { cache: { enabled: true, maxEntries: cacheEntries, policy: cachePolicy as any, maxBytes: cacheMaxBytes } } : {}),
            ...(backupDir ? {
              backup: {
                directory: resolvePath(backupDir),
                intervalMs: backupMinutes! * 60_000,
                retain: backupKeep ? { count: backupKeep } : undefined,
                passphrase: process.env.SSDISKDB_BACKUP_PASSPHRASE || undefined
              }
            } : {})
          });
        } catch (err: any) {
          if (isLevelLockedError(err)) {
            let detail = "";
            try {
              const config = await ConfigStore.open(dbPath);
              const endpoint = config.getControlEndpoint();
              config.close();
              if (endpoint && isProcessAlive(endpoint.pid)) detail = ` (process ${endpoint.pid})`;
            } catch {}
            console.error(`Failed to start server: SSDiskDB is already running for ${dbPath}${detail}. ` +
              "Use the CLI commands against it directly, or stop it first.");
          } else {
            console.error("Failed to start server:", err.message);
          }
          process.exit(1);
        }

        try {
          const config = (client as any).config as ConfigStore;

          // Optional environment-based initial admin account. It is applied only
          // when no admin account exists, so restarts never overwrite one.
          const envUser = process.env.SSDISKDB_USERNAME;
          const envPass = process.env.SSDISKDB_PASSWORD;
          if ((envUser || envPass) && !config.getAdmin()) {
            const problem = !envUser || !envPass
              ? "both SSDISKDB_USERNAME and SSDISKDB_PASSWORD must be set"
              : validateAccountUsername(envUser) || validateAccountPassword(envPass);
            if (problem) {
              console.error(`Ignoring SSDISKDB_USERNAME/SSDISKDB_PASSWORD: ${problem}.`);
            } else if (config.createAdminIfAbsent(envUser!, hashPassword(envPass!))) {
              console.log(`Initialized admin credentials from SSDISKDB_USERNAME/SSDISKDB_PASSWORD.`);
            }
          }

          // One certificate secures both public listeners: HTTPS for the dashboard, TLS for gRPC.
          const tlsKeyPath = getFlagValue("--tls-key") || process.env.SSDISKDB_TLS_KEY;
          const tlsCertPath = getFlagValue("--tls-cert") || process.env.SSDISKDB_TLS_CERT;
          if (Boolean(tlsKeyPath) !== Boolean(tlsCertPath)) {
            throw new Error("TLS requires both --tls-key and --tls-cert");
          }
          // Without flags, use the certificate uploaded on the dashboard's Connect page, if any.
          const tlsFiles = tlsKeyPath && tlsCertPath
            ? { key: readFileSync(tlsKeyPath), cert: readFileSync(tlsCertPath) }
            : readUploadedTls(dbPath);
          if (tlsFiles && !tlsKeyPath) console.log(`Using the HTTPS certificate uploaded from the dashboard (${join(dbPath, "tls")}).`);

          const host = getFlagValue("--host") || process.env.SSDISKDB_HOST || undefined;
          await client.startDashboard(port, tlsFiles, host);

          const grpcPort = parseInt(getFlagValue("--grpc-port") || "8972", 10);
          if (isNaN(grpcPort) || grpcPort < 0 || grpcPort > 65535) {
            throw new Error("Invalid gRPC port specified");
          }
          const grpcAddress = await client.startGrpcServer({
            host: host ?? "0.0.0.0",
            port: grpcPort,
            ...(tlsFiles ? { privateKey: tlsFiles.key, certChain: tlsFiles.cert } : {})
          });
          const respPortValue = getFlagValue("--resp-port") || process.env.SSDISKDB_RESP_PORT;
          let respAddress: string | undefined;
          if (respPortValue) {
            const respPort = parseInt(respPortValue, 10);
            if (isNaN(respPort) || respPort < 0 || respPort > 65535) {
              throw new Error("Invalid RESP port specified");
            }
            const respHost = getFlagValue("--resp-host") || process.env.SSDISKDB_RESP_HOST || "127.0.0.1";
            const respPassword = getFlagValue("--resp-password") || process.env.SSDISKDB_RESP_PASSWORD;
            const respKeyPath = getFlagValue("--resp-key") || process.env.SSDISKDB_RESP_KEY;
            const respCertPath = getFlagValue("--resp-cert") || process.env.SSDISKDB_RESP_CERT;
            const respCaPath = getFlagValue("--resp-ca") || process.env.SSDISKDB_RESP_CA;
            if (Boolean(respKeyPath) !== Boolean(respCertPath)) {
              throw new Error("RESP TLS requires both --resp-key and --resp-cert");
            }
            const respTls = respKeyPath && respCertPath ? {
              key: readFileSync(respKeyPath),
              cert: readFileSync(respCertPath),
              ...(respCaPath ? {
                ca: readFileSync(respCaPath),
                requestClientCertificate: true
              } : {})
            } : undefined;
            respAddress = await client.startRespServer({
              host: respHost,
              port: respPort,
              password: respPassword,
              tls: respTls
            });
          }

          // Lets CLI data commands for this folder run while this process holds it.
          await (client as any).startControlServer();

          console.log(`SSDiskDB Local Engine started successfully.`);
          console.log(`Dashboard is running at: ${tlsFiles ? "https" : "http"}://${host ?? "0.0.0.0"}:${port}`);
          console.log(`gRPC server is listening at: ${grpcAddress}${tlsFiles ? " (TLS)" : ""}`);
          if (respAddress) console.log(`RESP server is listening at: ${respAddress}`);
          const admin = config.getAdmin();
          if (admin) {
            console.log(`Credentials configured for user: ${admin.username}`);
          } else {
            console.log(`Admin account: not created yet. Use the setup link above or 'ssdiskdb credentials'.`);
          }
          console.log(`CLI commands for ${dbPath} are forwarded to this server while it runs.`);
          console.log(`Press Ctrl+C to terminate...`);

          installShutdownHandler(client, "Stopping server...");
        } catch (err: any) {
          console.error("Failed to start server:", err.message);
          await client.close().catch(() => {});
          process.exit(1);
        }
      }
    }
  } else if (command === "db") {
    const subCommand = args[1];
    if (subCommand === "methods") {
      if (args.includes("--json")) {
        console.log(JSON.stringify(DATA_OPERATIONS, null, 2));
      } else {
        for (const operation of DATA_OPERATIONS) {
          const access = operation.readOnly ? "read" : "write";
          const confirmation = operation.requiresConfirmation ? " (requires --yes)" : "";
          console.log(`${operation.category.padEnd(22)} ${operation.name} [${access}]${confirmation}`);
        }
      }
    } else if (subCommand === "call") {
      const methodName = args[2];
      const rawArguments = args[3];
      const operation = methodName ? getDataOperation(methodName) : undefined;
      if (!operation || rawArguments === undefined) {
        throw new Error("Usage: ssdiskdb db call <method> '<JSON-array>' [--yes] [--path <path>]");
      }
      const confirmed = args.includes("--yes");
      if (operation.requiresConfirmation && !confirmed) {
        throw new Error(`${methodName} requires --yes because it can change or remove data`);
      }

      let parsedArguments: unknown;
      try {
        parsedArguments = JSON.parse(rawArguments);
      } catch {
        throw new Error("Arguments must be valid JSON");
      }
      if (!Array.isArray(parsedArguments)) {
        throw new Error("Arguments must be a JSON array");
      }

      const result = await runDataOperation(operation.name, parsedArguments, confirmed);
      console.log(JSON.stringify(result, null, 2) ?? "undefined");
    } else {
      throw new Error("Usage: ssdiskdb db <methods|call>");
    }
  } else if (["ttl", "expire", "persist"].includes(command)) {
    const [, key, amount, extra] = positionalArgs(args, VALUE_FLAGS).filter((value) => !isConnectionUri(value));
    if (!key || (command === "expire") !== (amount !== undefined) || extra !== undefined) {
      console.error(`Error: Usage is ttl <key>, expire <key> <milliseconds>, or persist <key>, each with [--path <path>] or --remote/--grpc <target> --apiKey <key> --serverId <id>.`);
      process.exit(1);
    }
    try {
      if (command === "expire") {
        const ttl = Number(amount);
        if (!/^\d+$/.test(amount) || !Number.isSafeInteger(ttl)) throw new Error("TTL must be a non-negative whole number of milliseconds");
        console.log(await runDataOperation("expire", [key, ttl], false));
      } else {
        console.log(await runDataOperation(command, [key], false));
      }
    } catch (err: any) {
      console.error("TTL operation failed:", err.message);
      process.exit(1);
    }
  } else if (command === "credentials") {
    const username = getFlagValue("--username");
    const password = getFlagValue("--password");

    if (!username || !password) {
      console.error("Error: Both --username and --password are required.");
      printHelp();
      process.exit(1);
    }
    const problem = validateAccountUsername(username) || validateAccountPassword(password);
    if (problem) fail(problem);

    try {
      console.log(`Opening database at ${dbPath}...`);
      await withConfig(dbPath, (config) => {
        if (config.getSubaccount(username)) fail(`"${username}" is already used by a sub-account.`);
        const outcome = config.setAdmin(username, hashPassword(password));
        console.log(outcome === "created" ? "Admin account created." : "Admin account updated.");
        console.log(`Username set to: ${username}`);
        console.log(`Password ${outcome === "created" ? "set" : "updated"}. The password is not shown for security.`);
      });
      process.exit(0);
    } catch (err: any) {
      console.error("Failed to update credentials:", err.message);
      process.exit(1);
    }
  } else if (command === "server") {
    const subCommand = args[1];
    if (!subCommand || !["add", "remove", "list"].includes(subCommand)) {
      console.error("Error: Subcommand 'add', 'remove', or 'list' is required.");
      printHelp();
      process.exit(1);
    }

    try {
      console.log(`Opening database at ${dbPath}...`);
      await withConfig(dbPath, (config) => {
        if (subCommand === "add") {
          const address = args[2];
          if (!address || address.startsWith("--")) fail("Address (IP or Domain) is required.");
          const customKey = args[3] && !args[3].startsWith("--") ? args[3] : undefined;
          if (customKey !== undefined && customKey.length < 8) fail("A custom API key must be at least 8 characters.");
          const server = config.upsertServer(address, { apiKey: customKey });
          console.log(`Successfully allowed server: ${address}`);
          console.log(`Used API Key: ${server.apiKey}`);
        } else if (subCommand === "remove") {
          const address = args[2];
          if (!address || address.startsWith("--")) fail("Address (IP or Domain) is required.");
          if (!config.removeServer(address)) fail(`Server "${address}" not found.`);
          console.log(`Successfully removed server: ${address}`);
        } else {
          console.log(`\nAllowed Remote Servers:`);
          console.log(`------------------------`);
          const servers = config.listServers();
          // Keys stay off the screen (and out of terminal logs) unless asked for.
          const showKeys = args.includes("--show-keys");
          const shown = (key: string) =>
            showKeys ? key : key.length >= 12 ? `${key.slice(0, 5)}…${key.slice(-4)}` : "********";
          for (const server of servers) {
            const blocked = server.status === "blocked" ? " [blocked]" : "";
            console.log(`- ${server.address}  (API Key: ${shown(server.apiKey)})${blocked}`);
          }
          if (servers.length > 0 && !showKeys) {
            console.log(`(Keys are shortened. Add --show-keys to print them in full.)`);
          }
          if (servers.length === 0) {
            console.log(`(No remote servers allowed yet. Access is currently deny-all.)`);
          }
          console.log("");
        }
      });
      process.exit(0);
    } catch (err: any) {
      console.error("Failed to manage servers:", err.message);
      process.exit(1);
    }
  } else if (command === "subaccount") {
    const subCommand = args[1];
    if (!subCommand || !["create", "remove", "list"].includes(subCommand)) {
      console.error("Error: Subcommand 'create', 'remove', or 'list' is required.");
      printHelp();
      process.exit(1);
    }

    try {
      console.log(`Opening database at ${dbPath}...`);
      await withConfig(dbPath, async (config) => {
        if (subCommand === "create") {
          const username = getFlagValue("--username");
          const password = getFlagValue("--password");
          const role = getFlagValue("--role") || "junior";

          if (!config.getAdmin()) {
            fail("No admin account exists. Create it first: ssdiskdb credentials --username <name> --password <password>");
          }
          if (!username || !password) fail("Both --username and --password are required.");
          if (role !== "junior" && role !== "senior") fail("Invalid role. Must be 'junior' or 'senior'.");
          const problem = validateAccountUsername(username) || validateAccountPassword(password);
          if (problem) fail(problem);
          if (config.getAdmin()?.username === username) fail(`"${username}" is already the admin username.`);

          await requireAdmin(config);
          config.upsertSubaccount(username, hashPassword(password), role);
          console.log(`Successfully created sub-account: ${username} (${role})`);
        } else if (subCommand === "remove") {
          const username = args[2];
          if (!config.getAdmin()) {
            fail("No admin account exists. Create it first: ssdiskdb credentials --username <name> --password <password>");
          }
          if (!username || username.startsWith("--")) fail("Username is required.");
          await requireAdmin(config);
          if (!config.removeSubaccount(username)) fail(`Sub-account "${username}" not found.`);
          console.log(`Successfully removed sub-account: ${username}`);
        } else {
          console.log(`\nRegistered Sub-accounts:`);
          console.log(`------------------------`);
          const accounts = config.listSubaccounts();
          for (const account of accounts) console.log(`- ${account.username}  (Role: ${account.role})`);
          if (accounts.length === 0) {
            console.log(`(No sub-accounts registered yet.)`);
          }
          console.log("");
        }
      });
      process.exit(0);
    } catch (err: any) {
      console.error("Failed to manage sub-accounts:", err.message);
      process.exit(1);
    }
  } else if (command === "migrate") {
    const sub = args[1];
    const flag = (name: string, env?: string) => getFlagValue(name) ?? (env ? process.env[env] : undefined);
    const sourceUrl = flag("--source", "SSDISKDB_MIGRATE_SOURCE");
    const json = args.includes("--json");
    if (!["redis", "verify", "commands"].includes(sub) || !sourceUrl) {
      fail("Usage: ssdiskdb migrate <redis|verify|commands> --source redis://host:6379 [--target redis://host:port | --path <db-folder>] (see --help)");
    }
    const intFlag = (name: string, fallback: number) => {
      const raw = getFlagValue(name);
      if (raw === undefined) return fallback;
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value < 0) fail(`${name} must be a whole number`);
      return value;
    };
    let source: RedisSource | undefined;
    let target: MigrationTarget | undefined;
    try {
      source = new RedisSource(await RespClient.connect(sourceUrl!));
      if (sub === "commands") {
        const report = await analyzeRedisCommands(source);
        if (json) console.log(JSON.stringify(report, null, 2));
        else {
          console.log(`Commands used on ${report.source} (from INFO commandstats):`);
          for (const usage of report.commands) console.log(`  ${usage.supported ? "ok         " : "UNSUPPORTED"}  ${usage.command.padEnd(20)} ${usage.calls} calls`);
          console.log(report.unsupported.length === 0
            ? "Every command this Redis has served is implemented by SSDiskDB's RESP listener."
            : `${report.unsupported.length} command(s) are not implemented; change the code that sends them (or use the native API) before switching.`);
          console.log(report.note);
        }
        process.exit(0);
      }
      const targetUrl = flag("--target", "SSDISKDB_MIGRATE_TARGET");
      target = targetUrl ? new RespMigrationTarget(await RespClient.connect(targetUrl)) : await nativeTarget(dbPath);
      const reportFile = getFlagValue("--report");
      const writeReport = (report: unknown) => { if (reportFile) writeFileSync(resolvePath(reportFile), `${JSON.stringify(report, null, 2)}\n`); };
      if (sub === "verify") {
        const report = await verifyRedisMigration(source, target, { match: getFlagValue("--match"), batchSize: intFlag("--batch", 500), ttlToleranceMs: intFlag("--ttl-tolerance", 5000) });
        writeReport(report);
        if (json) console.log(JSON.stringify(report, null, 2));
        else printVerification(report);
        process.exit(report.ok ? 0 : 1);
      }
      const onConflict = (getFlagValue("--on-conflict") ?? "skip") as ConflictPolicy;
      if (!["skip", "overwrite", "fail"].includes(onConflict)) fail("--on-conflict must be skip, overwrite or fail");
      const dryRun = args.includes("--dry-run");
      console.error(`${dryRun ? "Dry run: reading" : "Migrating"} ${source.description} -> ${target.description} (on conflict: ${onConflict})`);
      const report = await migrateRedis(source, target, {
        match: getFlagValue("--match"),
        batchSize: intFlag("--batch", 500),
        retries: intFlag("--retries", 3),
        dryRun,
        onConflict,
        onProgress: (totals) => {
          if (!json) console.error(`  scanned ${totals.scanned}, ${dryRun ? "migratable" : "migrated"} ${totals.migrated}, skipped ${totals.skippedExisting}, failed ${totals.failed}, unsupported ${totals.unsupported}`);
        }
      });
      let verification: Awaited<ReturnType<typeof verifyRedisMigration>> | undefined;
      if (args.includes("--verify") && !dryRun) {
        verification = await verifyRedisMigration(source, target, { match: getFlagValue("--match"), ttlToleranceMs: intFlag("--ttl-tolerance", 5000) });
      }
      writeReport(verification ? { migration: report, verification } : report);
      if (json) console.log(JSON.stringify(verification ? { migration: report, verification } : report, null, 2));
      else {
        const t = report.totals;
        console.log(`${dryRun ? "Dry run finished" : "Migration finished"} in ${report.durationMs} ms`);
        console.log(`  scanned ${t.scanned} | ${dryRun ? "would migrate" : "migrated"} ${t.migrated} ${JSON.stringify(report.byType)} | skipped (already in target) ${t.skippedExisting} | expired ${t.expired} | vanished ${t.vanished} | failed ${t.failed} | unsupported ${t.unsupported}`);
        for (const item of report.unsupported.slice(0, 20)) console.log(`  unsupported: ${item.key} (${item.type})`);
        for (const item of report.failed.slice(0, 20)) console.log(`  failed: ${item.key} ${item.type ?? ""}: ${item.error}`);
        if (report.unsupported.length + report.failed.length > 40 && reportFile) console.log(`  full lists in ${reportFile}`);
        if (report.aborted) console.log("  aborted: a key already existed in the target (--on-conflict fail)");
        if (verification) printVerification(verification);
      }
      process.exit(report.totals.failed > 0 || report.aborted || (verification && !verification.ok) ? 1 : 0);
    } catch (err: any) {
      console.error("migrate failed:", err?.message ?? err);
      process.exit(1);
    } finally {
      await source?.client.close().catch(() => undefined);
      await target?.close().catch(() => undefined);
    }
  } else if (command === "backups") {
    try {
      await runBackupsCommand(args.slice(1), (action, input) => runAdminOperation(dbPath, "manageBackups", [action, input]), backupPassphrase);
    } catch (error: any) {
      fail(error.message);
    }
  } else if (MAINTENANCE_COMMANDS.includes(command)) {
    const positional = positionalArgs(args.slice(1), [...VALUE_FLAGS, ...MAINTENANCE_VALUE_FLAGS]);
    const json = args.includes("--json");
    const print = (value: unknown, text?: string) => console.log(json || text === undefined ? JSON.stringify(value, null, 2) : text);
    const requireFile = (label: string): string => {
      const file = positional[0];
      if (!file) fail(`Usage: ssdiskdb ${command} <${label}> [--path <db-folder>]`);
      return resolvePath(file);
    };
    try {
      if (command === "info") {
        print(await runAdminOperation(dbPath, "info", [{ countKeys: args.includes("--count-keys") }]));
      } else if (command === "usage") {
        const report: any = await runAdminOperation(dbPath, "usage", [{ top: Number(getFlagValue("--top") ?? 10) }]);
        print(report, formatUsage(report, dbPath));
      } else if (command === "health") {
        const report: any = await runAdminOperation(dbPath, "health", []);
        print(report);
        process.exit(report.status === "ok" ? 0 : 1);
      } else if (command === "check") {
        const report: any = await runAdminOperation(dbPath, "checkIntegrity", [{ repair: args.includes("--repair") }]);
        print(report);
        process.exit(report.ok ? 0 : 1);
      } else if (command === "compact") {
        await runAdminOperation(dbPath, "compact", []);
        print({ compacted: true }, "Compaction finished.");
      } else if (command === "readonly") {
        const mode = positional[0];
        if (mode !== "on" && mode !== "off") fail("Usage: ssdiskdb readonly <on|off> --path <db-folder> (affects the running server)");
        await runAdminOperation(dbPath, "setReadOnly", [mode === "on"], false, true);
        print({ readOnly: mode === "on" }, `Read-only mode ${mode}.`);
      } else if (command === "repair") {
        await repairDatabase(dbPath);
        print({ repaired: true }, `LevelDB repair finished for ${dbPath}. Run 'ssdiskdb check --repair' next to rebuild indexes.`);
      } else if (command === "backup") {
        const file = requireFile("backup-file");
        const passphrase = args.includes("--encrypt") ? backupPassphrase(true) : undefined;
        const result: any = await runAdminOperation(dbPath, "backup", [file, { compress: !args.includes("--no-compress"), passphrase }]);
        print(result, `Backup written: ${result.path} (${result.records} records, ${result.bytes} bytes${result.encrypted ? ", encrypted" : ""}${result.compressed ? ", gzip" : ""})`);
      } else if (command === "restore") {
        const file = requireFile("backup-file");
        if (!args.includes("--yes")) fail("restore replaces data; add --yes to confirm (or --merge --yes to keep keys that are not in the backup)");
        const result: any = await runAdminOperation(dbPath, "restore", [file, { mode: args.includes("--merge") ? "merge" : "replace", passphrase: backupPassphrase(false) }], true);
        print(result, `Restored ${result.restored} records from ${result.path} (${result.mode}; ${result.skippedExpired} already expired).`);
      } else if (command === "verify") {
        const file = requireFile("backup-file");
        const result = await verifyBackupFile(file, { passphrase: backupPassphrase(false) });
        print(result, result.ok
          ? `OK: ${result.records} records, created ${result.createdAt}${result.contentVerified ? ", content verified" : " (checksum only; set SSDISKDB_BACKUP_PASSPHRASE to verify encrypted content)"}`
          : `FAILED: ${result.error}`);
        process.exit(result.ok ? 0 : 1);
      } else if (command === "export") {
        const result: any = await runAdminOperation(dbPath, "exportData", [requireFile("file.jsonl")]);
        print(result, `Exported ${result.records} records to ${result.path}`);
      } else if (command === "import") {
        const file = requireFile("file.jsonl");
        if (!args.includes("--yes")) fail("import overwrites keys; add --yes to confirm (--replace also deletes keys that are not in the file)");
        const result: any = await runAdminOperation(dbPath, "importData", [file, { mode: args.includes("--replace") ? "replace" : "merge" }], true);
        print(result, `Imported ${result.imported} records from ${result.path} (${result.skippedExpired} already expired).`);
      } else if (command === "scan") {
        const limit = Number(getFlagValue("--limit") ?? 100);
        const page: any = await runDataOperation("getAllKeysPage", [{
          limit,
          ...(positional[0] ? { search: positional[0] } : {}),
          ...(getFlagValue("--type") ? { type: getFlagValue("--type") } : {}),
          ...(getFlagValue("--cursor") ? { cursor: getFlagValue("--cursor") } : {})
        }], false);
        if (json) print(page);
        else {
          for (const entry of page.entries) console.log(`${entry.key}\t${JSON.stringify(entry.value)?.slice(0, 120)}`);
          console.log(page.cursor ? `-- more: --cursor '${page.cursor}'` : "-- end");
        }
      }
      process.exit(0);
    } catch (err: any) {
      console.error(`${command} failed:`, err?.message ?? err);
      process.exit(1);
    }
  } else {
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Unexpected error:", err?.message ?? err);
  process.exit(1);
});
