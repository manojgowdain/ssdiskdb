// Starts the real programs for the end-to-end tests: the Rust engine and the Go
// dashboard, on free ports, with their data in a temporary folder.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const exe = process.platform === "win32" ? ".exe" : "";

export interface Engine { http: string; grpc: string; admin: string; resp: number; adminToken: string; folder: string }
export interface Stack {
  folder: string;
  engine: Engine;
  dashboard: { url: string; setupToken: string; binary: string };
  stop(): Promise<void>;
}
export interface Dashboard {
  url: string;
  /** The one-time setup token; empty when the data folder already has an account. */
  setupToken: string;
  /** What the dashboard logged up to the moment it was listening. */
  log: string;
  stop(): Promise<void>;
}
export interface DashboardOptions { binary: string; dataDir: string; engineAdmin: string; tokenFile: string; args?: string[]; configured?: boolean }

/** The engine binary: SSDB_ENGINE_BIN, or the debug build in engine/target. */
export function engineBinary(): string {
  const bin = process.env.SSDB_ENGINE_BIN || join(root, "engine", "target", "debug", `ssdiskdb-server${exe}`);
  if (!existsSync(bin)) throw new Error(`${bin} is missing: run \`cargo build -p ssdb-server\` in engine/ (or set SSDB_ENGINE_BIN)`);
  return bin;
}

/** The dashboard binary: SSDB_DASHBOARD_BIN, or built here with `go build` (the React UI is built first when it is missing or older than its source). */
export function dashboardBinary(out: string): string {
  if (process.env.SSDB_DASHBOARD_BIN) return process.env.SSDB_DASHBOARD_BIN;
  const web = join(root, "dashboard", "web");
  const index = join(web, "dist", "index.html");
  const newest = Math.max(...readdirSync(join(web, "src"), { recursive: true }).map((file) => statSync(join(web, "src", String(file))).mtimeMs));
  if (!existsSync(index) || statSync(index).mtimeMs < newest) {
    run("npm", ["ci", "--no-audit", "--no-fund"], web);
    run("npm", ["run", "build"], web);
  }
  const bin = join(out, `ssdiskdb-dashboard${exe}`);
  run("go", ["build", "-o", bin, "./cmd/ssdiskdb-dashboard"], join(root, "dashboard"));
  return bin;
}

function run(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${cwd}`);
}

/** Resolves with the first line of a stream that matches, rejects when the process exits first or after the timeout. */
function waitForLine(child: ChildProcess, stream: NodeJS.ReadableStream, pattern: RegExp, what: string, ms = 30_000): Promise<RegExpMatchArray> {
  return new Promise((resolveLine, reject) => {
    const seen: string[] = [];
    const lines = createInterface({ input: stream });
    const timer = setTimeout(() => fail(`timed out after ${ms} ms`), ms);
    const onExit = (code: number | null) => fail(`exited with code ${code}`);
    function fail(reason: string) {
      clearTimeout(timer); lines.close(); child.off("exit", onExit);
      reject(new Error(`${what} ${reason}. Output:\n${seen.join("\n")}`));
    }
    lines.on("line", (line) => {
      seen.push(line);
      const match = line.match(pattern);
      if (match) { clearTimeout(timer); child.off("exit", onExit); resolveLine(match); }
    });
    child.once("exit", onExit);
  });
}

function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); }, 10_000);
    child.once("exit", () => { clearTimeout(timer); done(); });
    child.kill();
  });
}

/** Keeps reading a stream so a full pipe never blocks the process; lines go to the log when SSDB_E2E_VERBOSE is set. */
function drain(stream: NodeJS.ReadableStream | null, name: string): void {
  if (!stream) return;
  createInterface({ input: stream }).on("line", (line) => { if (process.env.SSDB_E2E_VERBOSE) console.log(`[${name}] ${line}`); });
}

/** Starts a dashboard on a free port. `configured`: its data folder already has an account, so it prints no setup token. */
export async function startDashboard(options: DashboardOptions): Promise<Dashboard> {
  const child = spawn(options.binary, ["--port", "0", "--data-dir", options.dataDir,
    "--engine-config-db", join(options.dataDir, "absent.sqlite"), "--engine-admin", options.engineAdmin,
    "--engine-token-file", options.tokenFile, ...(options.args ?? [])], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  const collect = (chunk: Buffer) => { log += chunk.toString(); };
  child.stderr!.on("data", collect);
  try {
    const tokenLine = options.configured ? undefined : waitForLine(child, child.stdout!, /(\S+)\s*$/, "the dashboard (setup token)");
    const urlLine = waitForLine(child, child.stderr!, /url=(https?:\/\/[\w.:]+)/, "the dashboard (listener)");
    const [token, [, url]] = await Promise.all([tokenLine, urlLine]);
    child.stderr!.off("data", collect);
    drain(child.stdout, "dashboard"); drain(child.stderr, "dashboard");
    return { url, setupToken: token?.[1] ?? "", log, stop: () => stopProcess(child) };
  } catch (error) {
    await stopProcess(child);
    throw error;
  }
}

export async function startStack(): Promise<Stack> {
  const folder = mkdtempSync(join(tmpdir(), "ssdb-e2e-"));
  const children: ChildProcess[] = [];
  let dashboard: Dashboard | undefined;
  const stop = async () => {
    await dashboard?.stop();
    for (const child of children.reverse()) await stopProcess(child);
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    const engineFolder = join(folder, "engine");
    const engine = spawn(engineBinary(), ["--path", engineFolder, "--host", "127.0.0.1", "--port", "0",
      "--grpc-port", "0", "--admin-port", "0", "--resp-port", "0"], { env: { ...process.env, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(engine);
    const line = (await waitForLine(engine, engine.stdout!, /address=127\.0\.0\.1:\d+/, "the engine")).input!;
    drain(engine.stdout, "engine"); drain(engine.stderr, "engine");
    const port = (name: string) => {
      const match = line.match(new RegExp(`${name}=(?:Some\\()?127\\.0\\.0\\.1:(\\d+)`));
      if (!match) throw new Error(`no ${name} in the engine's startup line: ${line}`);
      return Number(match[1]);
    };
    const ports = { http: port("(?<![a-z_])address"), grpc: port("grpc_address"), admin: port("admin_address"), resp: port("resp_address") };
    const adminToken = readFileSync(join(engineFolder, "admin.token"), "utf8").trim();

    const binary = dashboardBinary(folder);
    dashboard = await startDashboard({ binary, dataDir: join(folder, "dashboard"),
      engineAdmin: `127.0.0.1:${ports.admin}`, tokenFile: join(engineFolder, "admin.token") });

    return {
      folder,
      engine: { http: `http://127.0.0.1:${ports.http}`, grpc: `127.0.0.1:${ports.grpc}`, admin: `127.0.0.1:${ports.admin}`,
        resp: ports.resp, adminToken, folder: engineFolder },
      dashboard: { url: dashboard.url, setupToken: dashboard.setupToken, binary },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
