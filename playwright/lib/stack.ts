// Starts the real programs for the end-to-end tests: the Rust engine and the Go
// dashboard, on free ports, with their data in a temporary folder.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  dashboard: { url: string; setupToken: string };
  stop(): Promise<void>;
}

/** The engine binary: SSDB_ENGINE_BIN, or the debug build in engine/target. */
export function engineBinary(): string {
  const bin = process.env.SSDB_ENGINE_BIN || join(root, "engine", "target", "debug", `ssdiskdb-server${exe}`);
  if (!existsSync(bin)) throw new Error(`${bin} is missing: run \`cargo build -p ssdb-server\` in engine/ (or set SSDB_ENGINE_BIN)`);
  return bin;
}

/** The dashboard binary: SSDB_DASHBOARD_BIN, or built here with `go build` (the React UI is built first when missing). */
export function dashboardBinary(out: string): string {
  if (process.env.SSDB_DASHBOARD_BIN) return process.env.SSDB_DASHBOARD_BIN;
  const web = join(root, "dashboard", "web");
  if (!existsSync(join(web, "dist", "index.html"))) {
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

/** Starts both programs. `env` is added to their environment. */
export async function startStack(env: Record<string, string> = {}): Promise<Stack> {
  const folder = mkdtempSync(join(tmpdir(), "ssdb-e2e-"));
  const children: ChildProcess[] = [];
  const stop = async () => {
    for (const child of children.reverse()) await stopProcess(child);
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    const engineFolder = join(folder, "engine");
    const engine = spawn(engineBinary(), ["--path", engineFolder, "--host", "127.0.0.1", "--port", "0",
      "--grpc-port", "0", "--admin-port", "0", "--resp-port", "0"], { env: { ...process.env, NO_COLOR: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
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

    const dashboard = spawn(dashboardBinary(folder), ["--port", "0", "--data-dir", join(folder, "dashboard"),
      "--engine-config-db", join(folder, "absent.sqlite"), "--engine-admin", `127.0.0.1:${ports.admin}`,
      "--engine-token-file", join(engineFolder, "admin.token")], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(dashboard);
    const tokenLine = waitForLine(dashboard, dashboard.stdout!, /(\S+)\s*$/, "the dashboard (setup token)");
    const urlLine = waitForLine(dashboard, dashboard.stderr!, /url=(http:\/\/[\w.:]+)/, "the dashboard (listener)");
    const [[, setupToken], [, url]] = await Promise.all([tokenLine, urlLine]);
    drain(dashboard.stdout, "dashboard"); drain(dashboard.stderr, "dashboard");

    return {
      folder,
      engine: { http: `http://127.0.0.1:${ports.http}`, grpc: `127.0.0.1:${ports.grpc}`, admin: `127.0.0.1:${ports.admin}`,
        resp: ports.resp, adminToken, folder: engineFolder },
      dashboard: { url, setupToken },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
