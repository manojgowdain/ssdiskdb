#!/usr/bin/env node
import { connect } from "../core/index.ts";
import type { SSDiskDBClient } from "../core/index.ts";
import readline from "node:readline";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_OPERATIONS, getDataOperation } from "../core/operation-catalog.ts";
import {
  ConfigStore,
  hashPassword,
  verifyPassword,
  validateAccountPassword,
  validateAccountUsername
} from "../core/config-store.ts";
import { callControl, isLevelLockedError, isProcessAlive } from "../core/control.ts";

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
SSDiskDB CLI - Manage your embedded cache and dashboard server

Usage:
  ssdiskdb <command> [options]

Commands:
  start           Starts the local database and web dashboard, or connects as a remote client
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
  --path <path>     Path to the database folder (default: ./ssdb-local-db)
  --remote <url>    Connect as a remote client to the specified central server URL
  --grpc <target>   Connect to the gRPC server at host:port (primary remote transport)
  --apiKey <key>    API key for remote client connection
  --serverId <id>   Server ID for remote client connection
  --grpc-port <n>   Local gRPC server port (default: 8972)
  --cache <n>       Keep up to n hot records in an in-memory LRU cache (or SSDISKDB_CACHE_ENTRIES; default: off)
  --resp-port <n>   RESP2 TCP listener port (default: disabled)
  --resp-host <h>   RESP bind address (default: 127.0.0.1)
  --resp-password <pw> RESP password (or SSDISKDB_RESP_PASSWORD)
  --tls-key <file>  TLS private-key PEM file: serves the dashboard over HTTPS and gRPC over TLS
  --tls-cert <file> TLS certificate PEM file (both, or SSDISKDB_TLS_KEY and SSDISKDB_TLS_CERT)
  --resp-key <file> RESP TLS private-key PEM file
  --resp-cert <file> RESP TLS certificate PEM file
  --resp-ca <file>  RESP client CA PEM file (for mutual TLS)

Options for 'credentials':
  --username <un>  Admin username (required, no ':')
  --password <pw>  Admin password (required, at least 8 characters)
  --path <path>    Path to the database folder (default: ./ssdb-local-db)

Options for 'server':
  add <address> [key]  Add an IP, Domain, or Server ID to allowed list (optionally specify custom API key)
  remove <address>     Remove an IP or Domain from allowed list
  list                 List all allowed servers and status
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

  // Helper to parse flag arguments
  const getFlagValue = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    if (idx !== -1 && idx + 1 < args.length) {
      return args[idx + 1];
    }
    return undefined;
  };

  const dbPath = getFlagValue("--path") || process.env.SSDISKDB_DATA_DIR || "./ssdb-local-db";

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

        let client: SSDiskDBClient;
        try {
          client = await connect({
            storagePath: dbPath,
            ...(cacheEntries ? { cache: { enabled: true, maxEntries: cacheEntries } } : {})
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
          const tlsFiles = tlsKeyPath && tlsCertPath
            ? { key: readFileSync(tlsKeyPath), cert: readFileSync(tlsCertPath) }
            : undefined;

          await client.startDashboard(port, tlsFiles);

          const grpcPort = parseInt(getFlagValue("--grpc-port") || "8972", 10);
          if (isNaN(grpcPort) || grpcPort < 0 || grpcPort > 65535) {
            throw new Error("Invalid gRPC port specified");
          }
          const grpcAddress = await client.startGrpcServer({
            host: "0.0.0.0",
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
          console.log(`Dashboard is running at: ${tlsFiles ? "https" : "http"}://0.0.0.0:${port}`);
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
          for (const server of servers) {
            const blocked = server.status === "blocked" ? " [blocked]" : "";
            console.log(`- ${server.address}  (API Key: ${server.apiKey})${blocked}`);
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
