/**
 * `ssdiskdb service`: runs `ssdiskdb start` in the background and brings it
 * back after a crash or a reboot, with whatever the operating system provides.
 *
 *   Linux    a systemd unit (per user, or system-wide when run as root)
 *   macOS    a launchd agent (or a daemon when run as root)
 *   Windows  a hidden launcher started at sign-in from the user's Run key; no administrator rights
 *   other    a detached process (containers and Linux without systemd): not restarted after a reboot
 *
 * systemd and launchd restart the server themselves. On Windows and without
 * systemd, `service supervise` does it: a small parent process around `start`.
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { CONFIG_DB_FILENAME, ConfigStore } from "../core/config-store.ts";
import { callControl, isProcessAlive } from "../core/control.ts";

export type ServiceManager = "systemd" | "launchd" | "windows" | "process";

export interface ServiceDefinition {
  name: string;
  manager: ServiceManager;
  /** Installed for the whole machine (root) rather than one user. */
  system: boolean;
  node: string;
  cli: string;
  envFile?: string;
  /** Arguments of `ssdiskdb start`, with absolute paths. */
  startArgs: string[];
  dataPath: string;
  port: number;
  logFile: string;
}

/** `start` flags a service accepts: those with a value, those naming a file or folder, and switches. */
const VALUE_FLAGS = ["--port", "--host", "--grpc-port", "--cache", "--cache-policy", "--cache-max-bytes", "--durability", "--resp-port", "--resp-host", "--backup-interval", "--backup-keep"];
const PATH_FLAGS = ["--path", "--tls-key", "--tls-cert", "--resp-key", "--resp-cert", "--resp-ca", "--backup-dir"];
const SWITCHES = ["--read-only"];
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const LAUNCHD_PREFIX = "org.js.ssdiskdb";
const WINDOWS_RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

export const SERVICE_HELP = `
ssdiskdb service - run SSDiskDB in the background

Usage:
  ssdiskdb service install [options]   Start now, and again after a crash or a reboot
  ssdiskdb service status              Is it running, where, and since when
  ssdiskdb service url                 The address for Redis libraries, with its password
  ssdiskdb service start | stop | restart
  ssdiskdb service logs [--lines <n>] [--follow]
  ssdiskdb service uninstall           Remove the service; the data is kept

The operating system is detected: systemd on Linux, launchd on macOS and a
hidden start-up entry on Windows.

Options for 'install':
  Most 'ssdiskdb start' options, for example --port, --path, --cache, --resp-port, --durability.
  --host <address>   Address to listen on (default: 127.0.0.1, this computer only;
                     use 0.0.0.0 to accept other machines, behind a firewall or TLS)
  --path <folder>    Database folder (default: ~/.ssdiskdb/data)
  --resp-port <port> Port for Redis libraries (default: 6379, or 6380 if that is taken)
  --no-redis         Do not listen for Redis libraries
  --env-file <file>  KEY=value file for secrets such as SSDISKDB_RESP_PASSWORD; without
                     one, a Redis password is generated for you
  Running install again without options keeps the previous ones.

Options for every command:
  --name <name>      Manage several services side by side (default: ssdiskdb)
`;

/** Where service definitions and logs live; override with SSDISKDB_HOME. */
export function serviceHome(): string {
  return process.env.SSDISKDB_HOME ? path.resolve(process.env.SSDISKDB_HOME) : path.join(os.homedir(), ".ssdiskdb");
}

const definitionFile = (name: string) => path.join(serviceHome(), "services", `${name}.json`);
const secretsFile = (name: string) => path.join(serviceHome(), "services", `${name}.env`);
const stopFile = (name: string) => path.join(serviceHome(), "services", `${name}.stop`);
const supervisorFile = (name: string) => path.join(serviceHome(), "services", `${name}.pid`);
const launcherFile = (name: string) => path.join(serviceHome(), "services", `${name}.vbs`);

export function readService(name = "ssdiskdb"): ServiceDefinition | undefined {
  try {
    return JSON.parse(fs.readFileSync(definitionFile(name), "utf8"));
  } catch (error: any) {
    if (error?.code === "ENOENT") return undefined;
    throw new Error(`Cannot read ${definitionFile(name)}: ${error.message}`);
  }
}

/** The database folder of the installed default service, so plain CLI commands find it. */
export function servicePath(): string | undefined {
  try { return readService()?.dataPath; } catch { return undefined; }
}

function command(file: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync(file, args, { encoding: "utf8", windowsHide: true });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`.trim() };
}

function must(file: string, args: string[]): void {
  const result = command(file, args);
  if (!result.ok) throw new Error(`${file} ${args.join(" ")} failed: ${result.output || "no output"}`);
}

const isRoot = () => typeof process.getuid === "function" && process.getuid() === 0;

export function detectManager(platform: string = process.platform): ServiceManager {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "launchd";
  if (platform === "linux" && fs.existsSync("/run/systemd/system")
    && command("systemctl", [...(isRoot() ? [] : ["--user"]), "show-environment"]).ok) return "systemd";
  return "process";
}

/** Splits `service install` arguments into validated `start` arguments with absolute paths. */
export function parseStartArgs(args: string[], cwd = process.cwd()): { startArgs: string[]; envFile?: string } {
  const startArgs: string[] = [];
  let envFile: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (SWITCHES.includes(flag)) {
      startArgs.push(flag);
      continue;
    }
    if (flag === "--resp-password") throw new Error("Other users could read a password on the command line. Put SSDISKDB_RESP_PASSWORD=... in a file and pass --env-file <file>.");
    const isPath = PATH_FLAGS.includes(flag) || flag === "--env-file";
    if (!isPath && !VALUE_FLAGS.includes(flag)) throw new Error(`'service install' does not accept ${flag}. See: ssdiskdb service --help`);
    const value = args[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    if (/[\r\n\0"]/.test(value)) throw new Error(`${flag} cannot contain quotes or line breaks`);
    if (flag === "--env-file") envFile = path.resolve(cwd, value);
    else startArgs.push(flag, isPath ? path.resolve(cwd, value) : value);
  }
  return { startArgs, envFile };
}

function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index < 0 ? undefined : args[index + 1];
}

/** The full command a service runs: node, its options, the CLI, `start` and its arguments. */
export function startCommand(service: ServiceDefinition): string[] {
  return [service.node, ...(service.envFile ? [`--env-file=${service.envFile}`] : []), service.cli, "start", ...service.startArgs];
}

const systemdQuote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

export function systemdUnit(service: ServiceDefinition): string {
  const log = service.logFile.replace(/%/g, "%%");
  return `# Written by 'ssdiskdb service install'. Run it again to change the settings.
[Unit]
Description=SSDiskDB key-value database (${service.name})
Documentation=https://ssdiskdb.js.org/guides/run-in-background/
After=network.target

[Service]
Type=simple
ExecStart=${startCommand(service).map(systemdQuote).join(" ")}
Restart=on-failure
RestartSec=2
TimeoutStopSec=30
UMask=0077
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=${service.system ? "multi-user.target" : "default.target"}
`;
}

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function launchdPlist(service: ServiceDefinition): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(`${LAUNCHD_PREFIX}.${service.name}`)}</string>
  <key>ProgramArguments</key>
  <array>
${startCommand(service).map((part) => `    <string>${xml(part)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${xml(service.logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(service.logFile)}</string>
</dict>
</plist>
`;
}

/** A script that starts the supervisor without a console window. */
export function windowsLauncher(service: ServiceDefinition, home = serviceHome()): string {
  const vbs = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const line = `${[service.node, service.cli].map((part) => `"${part}"`).join(" ")} service supervise --name ${service.name}`;
  return [
    "' Written by 'ssdiskdb service install'.",
    "Set shell = CreateObject(\"WScript.Shell\")",
    `shell.Environment("PROCESS")("SSDISKDB_HOME") = ${vbs(home)}`,
    `shell.Run ${vbs(line)}, 0, False`,
    ""
  ].join("\r\n");
}

const unitName = (service: ServiceDefinition) => `${service.name}.service`;
const unitFile = (service: ServiceDefinition) => service.system
  ? path.join("/etc/systemd/system", unitName(service))
  : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user", unitName(service));
const plistFile = (service: ServiceDefinition) => path.join(
  service.system ? "/Library" : path.join(os.homedir(), "Library"),
  service.system ? "LaunchDaemons" : "LaunchAgents",
  `${LAUNCHD_PREFIX}.${service.name}.plist`
);
const launchdDomain = (service: ServiceDefinition) => service.system ? "system" : `gui/${process.getuid!()}`;
const systemctlArgs = (service: ServiceDefinition, ...args: string[]) => [...(service.system ? [] : ["--user"]), ...args];
const runKeyValue = (service: ServiceDefinition) => `SSDiskDB (${service.name})`;

/** Writes the OS entry that starts the service at boot or sign-in. */
function register(service: ServiceDefinition, notes: string[]): void {
  if (service.manager === "systemd") {
    fs.mkdirSync(path.dirname(unitFile(service)), { recursive: true });
    fs.writeFileSync(unitFile(service), systemdUnit(service), { mode: 0o644 });
    must("systemctl", systemctlArgs(service, "daemon-reload"));
    must("systemctl", systemctlArgs(service, "enable", unitName(service)));
    if (!service.system && !command("loginctl", ["enable-linger", os.userInfo().username]).ok) {
      notes.push(`It starts when you log in. To start it at boot without a login, run: sudo loginctl enable-linger ${os.userInfo().username}`);
    }
  } else if (service.manager === "launchd") {
    fs.mkdirSync(path.dirname(plistFile(service)), { recursive: true });
    fs.writeFileSync(plistFile(service), launchdPlist(service), { mode: 0o644 });
  } else if (service.manager === "windows") {
    // UTF-16 with a byte order mark: Windows Script Host reads any path in it correctly.
    fs.writeFileSync(launcherFile(service.name), `\ufeff${windowsLauncher(service)}`, "utf16le");
    must("reg", ["add", WINDOWS_RUN_KEY, "/v", runKeyValue(service), "/t", "REG_SZ", "/d", `wscript.exe "${launcherFile(service.name)}"`, "/f"]);
    notes.push("It starts when you sign in to Windows.");
  } else {
    notes.push("This system has no systemd, so the server will not come back after a reboot. Run 'ssdiskdb service start' from your start-up scripts.");
  }
}

function unregister(service: ServiceDefinition): void {
  if (service.manager === "systemd") {
    command("systemctl", systemctlArgs(service, "disable", unitName(service)));
    fs.rmSync(unitFile(service), { force: true });
    command("systemctl", systemctlArgs(service, "daemon-reload"));
  } else if (service.manager === "launchd") {
    fs.rmSync(plistFile(service), { force: true });
  } else if (service.manager === "windows") {
    command("reg", ["delete", WINDOWS_RUN_KEY, "/v", runKeyValue(service), "/f"]);
    fs.rmSync(launcherFile(service.name), { force: true });
  }
}

/** The server that holds the service's database, if one answers. */
async function running(service: ServiceDefinition) {
  if (!fs.existsSync(path.join(service.dataPath, CONFIG_DB_FILENAME))) return undefined;
  const config = await ConfigStore.open(service.dataPath);
  let endpoint;
  let admin: string | undefined;
  try {
    endpoint = config.getControlEndpoint();
    admin = config.getAdmin()?.username;
  } finally {
    config.close();
  }
  if (!endpoint || !isProcessAlive(endpoint.pid)) return undefined;
  try {
    const health: any = await callControl(endpoint, "health", [], false, true);
    return { endpoint, health, admin };
  } catch {
    return undefined; // Another process reused the pid, or the server is shutting down.
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function waitUntil<T>(check: () => Promise<T | undefined>, timeoutMs: number): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await sleep(250);
  } while (Date.now() < deadline);
  return undefined;
}

function logSize(service: ServiceDefinition): number {
  try { return fs.statSync(service.logFile).size; } catch { return 0; }
}

function rotateLog(service: ServiceDefinition): void {
  if (logSize(service) <= MAX_LOG_BYTES) return;
  try { fs.renameSync(service.logFile, `${service.logFile}.1`); } catch { /* still open elsewhere: keep appending */ }
}

function logFrom(service: ServiceDefinition, position = 0): string {
  try { return fs.readFileSync(service.logFile).subarray(position).toString("utf8"); } catch { return ""; }
}

async function launch(service: ServiceDefinition): Promise<{ setupLink?: string; admin?: string }> {
  fs.rmSync(stopFile(service.name), { force: true });
  rotateLog(service);
  const logStart = logSize(service);
  if (service.manager === "systemd") {
    must("systemctl", systemctlArgs(service, "restart", unitName(service)));
  } else if (service.manager === "launchd") {
    // After a bootout, launchd can refuse the same label for a moment.
    let result = { ok: false, output: "" };
    for (let attempt = 0; attempt < 10 && !result.ok; attempt++) {
      if (attempt > 0) await sleep(500);
      result = command("launchctl", ["bootstrap", launchdDomain(service), plistFile(service)]);
    }
    if (!result.ok) throw new Error(`launchctl could not start the service: ${result.output}`);
  } else if (service.manager === "windows") {
    must("wscript.exe", [launcherFile(service.name)]);
  } else {
    spawn(service.node, [service.cli, "service", "supervise", "--name", service.name], { detached: true, stdio: "ignore" }).unref();
  }
  const live = await waitUntil(() => running(service), 30_000);
  if (!live) {
    const lines = logFrom(service, logStart).trim().split(/\r?\n/).slice(-8).join("\n");
    throw new Error(`The server did not start within 30 seconds. Last log lines (${service.logFile}):\n${lines || "(empty)"}`);
  }
  const links = logFrom(service, logStart).match(/https?:\/\/\S+\/setup\?token=\S+/g);
  return { admin: live.admin, setupLink: live.admin || !links ? undefined : links[links.length - 1] };
}

/** Stops the server cleanly; resolves to whether one was running. */
async function halt(service: ServiceDefinition): Promise<boolean> {
  const live = await running(service);
  if (service.manager === "systemd") {
    must("systemctl", systemctlArgs(service, "stop", unitName(service)));
  } else if (service.manager === "launchd") {
    command("launchctl", ["bootout", `${launchdDomain(service)}/${LAUNCHD_PREFIX}.${service.name}`]);
  } else {
    // The supervisor watches for this file, so a server that keeps crashing stops too.
    fs.writeFileSync(stopFile(service.name), "");
    if (live) await callControl(live.endpoint, "shutdown", [], false, true);
  }
  const stopped = await waitUntil(async () => ((await running(service)) ? undefined : true), 30_000);
  if (!stopped) throw new Error("The server is still running after 30 seconds");
  // Let the process finish closing the database folder before anything reopens it.
  if (live) await waitUntil(async () => (isProcessAlive(live.endpoint.pid) ? undefined : true), 15_000);
  // The supervisor leaves last. Until then Windows cannot replace the files it has open, as an upgrade does.
  if (service.manager === "windows" || service.manager === "process") {
    await waitUntil(async () => (fs.existsSync(supervisorFile(service.name)) && isProcessAlive(Number(fs.readFileSync(supervisorFile(service.name), "utf8"))) ? undefined : true), 10_000);
  }
  return live !== undefined;
}

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

/** Parent process of `ssdiskdb start` where the OS does not restart it: waits longer after each quick crash. */
async function supervise(service: ServiceDefinition): Promise<void> {
  fs.mkdirSync(path.dirname(service.logFile), { recursive: true });
  fs.writeFileSync(supervisorFile(service.name), String(process.pid));
  const stopRequested = () => fs.existsSync(stopFile(service.name));
  let delay = 1_000;
  for (;;) {
    rotateLog(service);
    const log = fs.openSync(service.logFile, "a", 0o600);
    const startedAt = Date.now();
    const [file, ...args] = startCommand(service);
    const child = spawn(file, args, { stdio: ["ignore", log, log], windowsHide: true });
    // `stop` asks the server to close first; this ends one that does not.
    const watcher = setInterval(() => {
      try {
        if (Date.now() - fs.statSync(stopFile(service.name)).mtimeMs > 20_000) child.kill();
      } catch { /* no stop request */ }
    }, 1_000);
    const forward = () => { child.kill("SIGTERM"); };
    process.once("SIGTERM", forward);
    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(1));
      child.once("exit", resolve);
    });
    clearInterval(watcher);
    process.off("SIGTERM", forward);
    if (code === 0 || stopRequested()) {
      fs.closeSync(log);
      return;
    }
    if (Date.now() - startedAt > 60_000) delay = 1_000;
    fs.writeSync(log, `[service] The server ended with code ${code}; restarting in ${delay / 1000} s.\n`);
    fs.closeSync(log);
    for (let waited = 0; waited < delay; waited += 500) {
      if (stopRequested()) return;
      await sleep(500);
    }
    delay = Math.min(delay * 2, 30_000);
  }
}

const MANAGER_LABELS: Record<ServiceManager, string> = {
  systemd: "systemd",
  launchd: "launchd",
  windows: "Windows sign-in entry",
  process: "background process"
};

/** redis://…, with the password if this user may read it; undefined when the service has no Redis port. */
function redisUrl(service: ServiceDefinition): string | undefined {
  const port = flagValue(service.startArgs, "--resp-port");
  if (!port) return undefined;
  let password = "";
  try {
    password = service.envFile ? /^SSDISKDB_RESP_PASSWORD=(.*)$/m.exec(fs.readFileSync(service.envFile, "utf8"))?.[1].trim().replace(/^(["'])(.*)\1$/, "$2") ?? "" : "";
  } catch { /* shown without it */ }
  const host = flagValue(service.startArgs, "--resp-host") ?? "localhost";
  return `${service.startArgs.includes("--resp-key") ? "rediss" : "redis"}://${password ? `default:${encodeURIComponent(password)}@` : ""}${host}:${port}`;
}

function dashboardUrl(service: ServiceDefinition): string {
  const host = flagValue(service.startArgs, "--host") ?? "127.0.0.1";
  const shown = ["127.0.0.1", "0.0.0.0", "::", "::1"].includes(host) ? "localhost" : host;
  // HTTPS from --tls-key, or from a certificate uploaded on the dashboard's Connect page.
  const dataPath = flagValue(service.startArgs, "--path");
  const uploaded = dataPath !== undefined && fs.existsSync(path.join(dataPath, "tls", "cert.pem")) && fs.existsSync(path.join(dataPath, "tls", "key.pem"));
  return `${service.startArgs.includes("--tls-key") || uploaded ? "https" : "http"}://${shown}:${service.port}`;
}

async function install(name: string, args: string[]): Promise<void> {
  const previous = readService(name);
  const redis = !args.includes("--no-redis");
  args = args.filter((arg) => arg !== "--no-redis");
  const parsed = args.length === 0 && previous && redis ? { startArgs: previous.startArgs, envFile: previous.envFile } : parseStartArgs(args);
  const startArgs = [...parsed.startArgs];
  if (parsed.envFile && !fs.existsSync(parsed.envFile)) throw new Error(`--env-file: ${parsed.envFile} does not exist`);
  const defaults: Array<[string, string]> = [
    ["--host", "127.0.0.1"],
    ["--path", previous?.dataPath ?? path.join(serviceHome(), name === "ssdiskdb" ? "data" : `data-${name}`)],
    ["--port", "8971"],
    ["--grpc-port", "8972"]
  ];
  for (const [flag, value] of defaults) if (!startArgs.includes(flag)) startArgs.push(flag, value);
  const ports = (["--port", "--grpc-port"] as const).map((flag) => [flag, Number(flagValue(startArgs, flag))] as const);
  for (const [flag, value] of ports) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${flag} must be a port number from 1 to 65535`);
  }
  let secrets: string | undefined;
  if (previous) await halt(previous);
  if (redis && !parsed.envFile) {
    // Keep the password across reinstalls, so clients keep working.
    parsed.envFile = secretsFile(name);
    if (!fs.existsSync(parsed.envFile)) secrets = `SSDISKDB_RESP_PASSWORD=${crypto.randomBytes(24).toString("base64url")}\n`;
    if (!startArgs.includes("--resp-port")) startArgs.push("--resp-port", await portFree(6379, "127.0.0.1") ? "6379" : "6380");
  }
  const cli = fs.realpathSync(process.argv[1]);
  const service: ServiceDefinition = {
    name,
    manager: detectManager(),
    system: isRoot(),
    node: process.execPath,
    cli,
    envFile: parsed.envFile,
    startArgs,
    dataPath: flagValue(startArgs, "--path")!,
    port: ports[0][1],
    logFile: path.join(serviceHome(), "logs", `${name}.log`)
  };

  if (!previous && await running(service)) {
    throw new Error(`Another 'ssdiskdb start' already has ${service.dataPath} open. Stop it first.`);
  }
  const host = flagValue(startArgs, "--host")!;
  for (const [flag, value] of ports) {
    if (!(await portFree(value, host))) throw new Error(`Port ${value} is already in use. Choose another with ${flag} <port>.`);
  }
  const respPort = flagValue(startArgs, "--resp-port");
  if (respPort && !(await portFree(Number(respPort), flagValue(startArgs, "--resp-host") ?? "127.0.0.1"))) {
    throw new Error(`Port ${respPort} is already in use. Choose another with --resp-port <port>, or --no-redis.`);
  }

  const notes: string[] = [];
  fs.mkdirSync(path.dirname(definitionFile(name)), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(service.logFile), { recursive: true, mode: 0o700 });
  fs.mkdirSync(service.dataPath, { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(service.logFile, "a", 0o600)); // The log can hold the one-time setup link.
  fs.writeFileSync(definitionFile(name), `${JSON.stringify(service, null, 2)}\n`, { mode: 0o600 });
  if (secrets) fs.writeFileSync(service.envFile!, secrets, { mode: 0o600 });
  register(service, notes);
  const { setupLink, admin } = await launch(service);

  if (/[\\/]_npx[\\/]/.test(cli)) {
    notes.push("You ran this through npx, whose cache can be cleared. For a lasting service: npm install -g @manojgowdain/ssdiskdb@0.5, then 'ssdiskdb service install'.");
  }
  console.log(`SSDiskDB is running in the background (${MANAGER_LABELS[service.manager]}).`);
  console.log(`  Dashboard  ${dashboardUrl(service)}`);
  if (redisUrl(service)) console.log(`  Redis      ${redisUrl(service)}`);
  console.log(`  Data       ${service.dataPath}`);
  console.log(`  Log        ${service.logFile}`);
  if (setupLink) console.log(`\nCreate your admin account (this link works once):\n  ${setupLink}`);
  else if (admin) console.log(`\nSign in as ${admin}.`);
  for (const note of notes) console.log(`\nNote: ${note}`);
  console.log("\nManage it with: ssdiskdb service status | stop | start | restart | logs | uninstall");
}

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.floor(ms / 1000)} s`;
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.floor(minutes / 1440)} d ${Math.floor((minutes % 1440) / 60)} h`;
}

async function logs(service: ServiceDefinition, lines: number, follow: boolean): Promise<void> {
  process.stdout.write(`${logFrom(service).trimEnd().split(/\r?\n/).slice(-lines).join("\n")}\n`);
  if (!follow) return;
  let position = logSize(service);
  for (;;) {
    await sleep(500);
    const size = logSize(service);
    if (size < position) position = 0;
    if (size > position) {
      process.stdout.write(logFrom(service, position));
      position = size;
    }
  }
}

async function status(service: ServiceDefinition, json: boolean): Promise<number> {
  const live = await running(service);
  if (json) {
    console.log(JSON.stringify({
      name: service.name,
      manager: service.manager,
      running: Boolean(live),
      pid: live?.endpoint.pid,
      health: live?.health.status,
      url: dashboardUrl(service),
      dataPath: service.dataPath,
      logFile: service.logFile,
      startArgs: service.startArgs
    }, null, 2));
    return live ? 0 : 3;
  }
  console.log(live
    ? `${service.name} is running (pid ${live.endpoint.pid}, up ${duration(Date.now() - live.endpoint.startedAt)}, health ${live.health.status}).`
    : `${service.name} is installed but not running. Start it with: ssdiskdb service start`);
  console.log(`  Managed by ${MANAGER_LABELS[service.manager]}`);
  console.log(`  Dashboard  ${dashboardUrl(service)}`);
  console.log(`  Data       ${service.dataPath}`);
  console.log(`  Log        ${service.logFile}`);
  if (live && !live.admin) console.log("  No admin account yet: ssdiskdb credentials --username <name> --password <password>");
  return live ? 0 : 3;
}

/** Runs `ssdiskdb service <...args>`; resolves to the exit code. */
export async function runServiceCommand(args: string[]): Promise<number> {
  const rest = [...args];
  const action = rest.shift();
  if (!action || ["--help", "-h", "help"].includes(action) || rest.includes("--help")) {
    console.log(SERVICE_HELP);
    return 0;
  }
  let name = "ssdiskdb";
  const nameIndex = rest.indexOf("--name");
  if (nameIndex >= 0) {
    name = rest[nameIndex + 1] ?? "";
    rest.splice(nameIndex, 2);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) throw new Error("--name takes letters, digits, dashes and underscores");
  if (action === "install") {
    await install(name, rest);
    return 0;
  }
  if (!["status", "url", "start", "stop", "restart", "logs", "uninstall", "supervise"].includes(action)) {
    throw new Error(`Unknown service command: ${action}. See: ssdiskdb service --help`);
  }
  const service = readService(name);
  if (!service) {
    const missing = `No service named ${name} is installed. Install it with: ssdiskdb service install`;
    if (action !== "status" && action !== "uninstall") throw new Error(missing);
    console.log(missing);
    return action === "status" ? 3 : 0;
  }

  if (action === "supervise") {
    await supervise(service);
  } else if (action === "url") {
    const url = redisUrl(service);
    if (!url) throw new Error("This service has no Redis port. Add one with: ssdiskdb service install");
    console.log(url);
  } else if (action === "status") {
    return status(service, rest.includes("--json"));
  } else if (action === "start") {
    if (await running(service)) {
      console.log(`${name} is already running at ${dashboardUrl(service)}.`);
    } else {
      await launch(service);
      console.log(`Started ${name}: ${dashboardUrl(service)}`);
    }
  } else if (action === "stop") {
    console.log((await halt(service))
      ? `Stopped ${name}. It starts again at the next boot or sign-in, or with: ssdiskdb service start`
      : `${name} was not running.`);
  } else if (action === "restart") {
    await halt(service);
    await launch(service);
    console.log(`Restarted ${name}: ${dashboardUrl(service)}`);
  } else if (action === "logs") {
    const lines = Number(flagValue(rest, "--lines") ?? 50);
    if (!Number.isSafeInteger(lines) || lines < 1) throw new Error("--lines must be a whole number, 1 or more");
    await logs(service, lines, rest.includes("--follow"));
  } else {
    await halt(service);
    unregister(service);
    fs.rmSync(definitionFile(name), { force: true });
    fs.rmSync(secretsFile(name), { force: true });
    fs.rmSync(stopFile(name), { force: true });
    fs.rmSync(supervisorFile(name), { force: true });
    console.log(`Removed the ${name} service. Your data is still in ${service.dataPath}`);
  }
  return 0;
}
