#!/usr/bin/env node
// Conformance runner: runs the client suites in test/ against any SSDiskDB server.
//
//   SSDISKDB_URL=ssdiskdb://<key>@host:8971/<server-id> SSDISKDB_API_KEY=<key> node conformance/run.mjs
//   node conformance/run.mjs --local      # starts a throwaway `ssdiskdb start` (Node 0.5) and runs against it
//   node conformance/run.mjs --local|--rust --path <folder>   # the same, serving an existing folder in place (see release-drill.mjs)
//   node conformance/run.mjs --rust [<ssdiskdb-server>] # starts a throwaway Rust server (default: the debug build in engine/target)
//
// Inputs (environment):
//   SSDISKDB_URL        required (not with --local or --rust): HTTP connection URI of the server under test
//   SSDISKDB_API_KEY    required (not with --local or --rust): the API key of that server ID
//   SSDISKDB_GRPC_URL   optional: defaults to ssdiskdb+grpc://<key>@<host>:8972/<id>
//   SSDISKDB_REDIS_URL  optional: defaults to redis://<id>:<key>@<host>:6379
//   SSDISKDB_OTHER_URL  optional: a second server ID on the same server; enables the isolation checks
//   SSDISKDB_OTHER_GRPC_URL optional: the gRPC URI of that second server ID
//   SSDISKDB_REDIS_MAIN_URL optional: the RESP main keyspace (listener password); enables one more check
//   CONFORMANCE_SUITES  optional: comma list of suites to run (default: all), see SUITES below
//   CONFORMANCE_CLIENT  optional: "local" (default) tests the working-copy clients (legacy/node-0.x/, python-sdk/,
//                       go-sdk/, rust-sdk/, java-sdk/), without touching any package.json, go.mod or lock file; "npm" tests the
//                       published packages (npm, PyPI, the Go module in go.mod, JSR)
//   CONFORMANCE_PYTHON  optional: the Python used to create test/python/.venv (default py on Windows, else python3)
//   CONFORMANCE_MAVEN   optional: the Maven command for the Java suites (default mvn); it installs java-sdk/ in the
//                       local Maven repository
//
// conformance/run.sh and conformance/run.ps1 are thin wrappers around this file.
// Exit code: 0 when every suite passes.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, connect as tcpConnect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const testDir = join(root, "test");
const isWin = process.platform === "win32";

const client = process.env.CONFORMANCE_CLIENT || "local";
if (!["local", "npm"].includes(client)) fail('CONFORMANCE_CLIENT must be "local" or "npm"');
const python = process.env.CONFORMANCE_PYTHON || (isWin ? "py" : "python3");
const venvPython = join(testDir, "python", ".venv", isWin ? "Scripts/python.exe" : "bin/python");

/**
 * Each suite: a name, the folder under test/ it runs in, an install step (returns false on failure)
 * and the command. The "-shared" suites run the runtime-agnostic feature list (test/shared/suite.mjs
 * for JS; its Python and Go ports), the others the client's own end-to-end checks.
 * A suite with a transport gets that transport's URI in SSDISKDB_URL and its name
 * in SSDISKDB_TRANSPORT; the "-grpc" ones are the 1.0 SDKs' default.
 */
const both = (suite) => [
  { ...suite, transport: "http" },
  // The published clients before 1.0 have no gRPC.
  ...(client === "local" ? [{ ...suite, name: `${suite.name}-grpc`, transport: "grpc" }] : []),
];
const maven = process.env.CONFORMANCE_MAVEN || "mvn";
const SUITES = [
  { name: "node", cwd: "node", install: (cwd) => installNode(cwd), cmd: () => ["node", ["test.mjs"]] },
  { name: "shared", cwd: "node", install: (cwd) => installNode(cwd), cmd: () => ["node", ["run.mjs"]] },
  ...both({ name: "python", cwd: "python", install: (cwd) => installPython(cwd), cmd: () => [venvPython, ["-I", "test_e2e.py"]] }),
  ...both({ name: "python-shared", cwd: "python", install: (cwd) => installPython(cwd), cmd: () => [venvPython, ["-I", "run.py"]] }),
  ...both({ name: "go", cwd: "go", install: (cwd) => installGo(cwd), cmd: () => ["go", ["run", "."]] }),
  ...both({ name: "go-shared", cwd: "go", install: (cwd) => installGo(cwd), cmd: () => ["go", ["run", "./run"]] }),
  // Not published yet, so there is only the working copy.
  ...(client === "local" ? [
    ...both({ name: "rust", cwd: "rust", install: () => true, cmd: () => ["cargo", ["run", "--quiet"]] }),
    ...both({ name: "java", cwd: "java", install: (cwd) => installJava(cwd), cmd: () => [maven, ["-q", "-B", "compile", "exec:java"]] }),
  ] : []),
  { name: "bun", cwd: "bun", install: (cwd) => installBun(cwd), cmd: () => ["bun", ["test.mjs"]] },
  { name: "bun-shared", cwd: "bun", install: (cwd) => installBun(cwd), cmd: () => ["bun", ["run.mjs"]] },
  { name: "deno", cwd: "deno", install: (cwd) => installDeno(cwd), cmd: () => ["deno", denoArgs("test.ts")] },
  { name: "deno-shared", cwd: "deno", install: (cwd) => installDeno(cwd), cmd: () => ["deno", denoArgs("run.ts")] },
];

const extraEnv = {}; // set by install steps (GOWORK)
const installed = new Map(); // folder -> install result, so each folder installs once per run
const once = (fn) => (cwd) => { if (!installed.has(cwd)) installed.set(cwd, fn(cwd)); return installed.get(cwd); };
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }; // junctions count
/** A link to legacy/node-0.x: an older checkout left links to folders that moved or now hold the 1.0 client. */
const linksToLegacy = (p) => { try { return isLink(p) && realpathSync(p) === realpathSync(join(root, "legacy", "node-0.x")); } catch { return false; } };
const markerOf = (file) => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } };
function needSdkDist() {
  if (!existsSync(join(root, "legacy", "node-0.x", "dist"))) fail("legacy/node-0.x/dist is missing: run `cd legacy/node-0.x && npm run build` first");
}

/** test/node: npm ci, then the JS client the run asks for (a link to legacy/node-0.x/, or the published package). */
const installNode = once(async (cwd) => {
  const pkg = join(cwd, "node_modules", "@manojgowdain", "ssdiskdb");
  const npmFlags = ["--no-audit", "--no-fund"];
  if (!existsSync(join(cwd, "node_modules")) || (client === "npm" && isLink(pkg))) {
    if (await run("npm", ["ci", ...npmFlags], { cwd })) return false;
  }
  // A link left by an older checkout (sdk/ was renamed legacy/node-0.x/) points nowhere: link again.
  if (client === "local" && !linksToLegacy(pkg)) {
    needSdkDist();
    if (await run("npm", ["install", "--no-save", ...npmFlags, "../../legacy/node-0.x"], { cwd })) return false;
  }
  return true;
});

/** test/python: a .venv with redis-py and the client (python-sdk/ editable, or ssdiskdb from PyPI). */
const installPython = once(async (cwd) => {
  const marker = join(cwd, ".venv", ".conformance-client");
  if (!existsSync(venvPython)) {
    const pyArgs = python === "py" ? ["-3", "-m", "venv", ".venv"] : ["-m", "venv", ".venv"];
    if (await run(python, pyArgs, { cwd })) return false;
  }
  if (markerOf(marker) === client) return true;
  const pkg = client === "local" ? ["-e", join(root, "python-sdk")] : ["ssdiskdb"];
  if (await run(venvPython, ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "redis", ...pkg], { cwd })) return false;
  writeFileSync(marker, client);
  return true;
});

/** test/go: the Go client from go-sdk/ through a go.work in test/go/tmp, or the version in go.mod. */
const installGo = once(async (cwd) => {
  if (client === "npm") { extraEnv.GOWORK = "off"; return true; }
  mkdirSync(join(cwd, "tmp"), { recursive: true });
  const work = join(cwd, "tmp", "go.work");
  const goVersion = /^go (\S+)/m.exec(readFileSync(join(cwd, "go.mod"), "utf8"))[1];
  writeFileSync(work, `go ${goVersion}\n\nuse (\n\t..\n\t../../../go-sdk\n)\n`);
  extraEnv.GOWORK = work;
  return true;
});

/** test/java: a separate application, so it needs the client's JAR in the local Maven repository. */
const installJava = once(async () =>
  await run(maven, ["-q", "-B", "install", "-DskipTests", "-Dmaven.javadoc.skip=true"], { cwd: join(root, "java-sdk") }) === 0);

/** test/bun: bun install, then a link to legacy/node-0.x/ in place of the published package. */
const installBun = once(async (cwd) => {
  const pkg = join(cwd, "node_modules", "@manojgowdain", "ssdiskdb");
  if (!existsSync(join(cwd, "node_modules")) || (client === "npm" && isLink(pkg))) {
    rmSync(join(cwd, "node_modules"), { recursive: true, force: true });
    if (await run("bun", ["install", "--frozen-lockfile"], { cwd })) return false;
  }
  if (client === "local" && !linksToLegacy(pkg)) {
    needSdkDist();
    rmSync(pkg, { recursive: true, force: true });
    symlinkSync(join(root, "legacy", "node-0.x"), pkg, "junction");
  }
  return true;
});

/** test/deno: an import map in test/deno/tmp sends the JSR import to legacy/node-0.x/mod.ts (local client). */
const installDeno = once(async (cwd) => {
  if (client === "npm") return true;
  mkdirSync(join(cwd, "tmp"), { recursive: true });
  const sdkConfig = JSON.parse(readFileSync(join(root, "legacy", "node-0.x", "deno.json"), "utf8"));
  const map = { imports: { ...sdkConfig.imports } };
  for (const file of [join(cwd, "test.ts"), join(cwd, "run.ts")]) {
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/"(jsr:@manojgowdain\/ssdiskdb[^"]*)"/g)) {
      map.imports[spec] = pathToFileURL(join(root, "legacy", "node-0.x", "mod.ts")).href;
    }
  }
  writeFileSync(join(cwd, "tmp", "import_map.json"), JSON.stringify(map, null, 2));
  return true;
});

function denoArgs(file) {
  const map = client === "local" ? ["--no-lock", "--import-map=tmp/import_map.json"] : [];
  return ["run", "-A", ...map, file];
}

let server; // the child process with --local or --rust
let serverDir;

const args = process.argv.slice(2);
const local = args.includes("--local");
const rustAt = args.indexOf("--rust");
const rust = rustAt >= 0;
if (local && rust) fail("--local and --rust cannot be combined");
const pathAt = args.indexOf("--path");
const localPath = pathAt >= 0 ? args[pathAt + 1] : undefined;
if (pathAt >= 0 && (!localPath || (!local && !rust))) fail("--path <folder> needs --local or --rust");
function fail(msg) {
  console.error(`conformance: ${msg}`);
  // A server left running keeps our output open, and whoever reads it waits forever.
  if (server) { const child = server; server = undefined; child.kill(); }
  process.exit(2);
}

function run(cmd, argv, opts = {}) {
  return new Promise((res) => {
    const child = spawn(cmd, argv, { stdio: "inherit", shell: isWin && (cmd === "npm" || cmd === maven), ...opts });
    child.on("exit", (code) => res(code ?? 1));
    child.on("error", (e) => { console.error(`${cmd}: ${e.message}`); res(1); });
  });
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); });
  });
}

function portOpen(port) {
  return new Promise((res) => {
    const sock = tcpConnect(port, "127.0.0.1");
    sock.once("connect", () => { sock.destroy(); res(true); });
    sock.once("error", () => res(false));
  });
}

/** Starts the 0.5 server from legacy/node-0.x/dist in a temporary folder with two registered server IDs. */
async function startLocal() {
  const cli = join(root, "legacy", "node-0.x", "dist", "cjs", "cli", "index.js");
  if (!existsSync(cli)) fail("legacy/node-0.x/dist is missing: run `cd legacy/node-0.x && npm run build` first");
  serverDir = mkdtempSync(join(tmpdir(), "ssdiskdb-conformance-"));
  // --path: serve an existing folder in place (the rollback gate passes its own temporary copy).
  const data = localPath ? resolve(localPath) : join(serverDir, "data");
  if (localPath && !existsSync(join(data, "CURRENT"))) fail(`--path ${localPath} holds no database`);
  const key = `ssdb_conf${randomBytes(12).toString("hex")}`;
  const otherKey = `ssdb_conf${randomBytes(12).toString("hex")}`;
  const quiet = { stdio: ["ignore", "ignore", "inherit"] };
  for (const [id, k] of [["conformance-main", key], ["conformance-other", otherKey]]) {
    if (await run("node", [cli, "server", "add", id, k, "--path", data], quiet)) fail(`could not register ${id}`);
  }
  const [http, grpc, resp] = [await freePort(), await freePort(), await freePort()];
  const respPassword = randomBytes(16).toString("hex");
  server = spawn("node", [cli, "start", "--path", data, "--host", "127.0.0.1", "--port", String(http),
    "--grpc-port", String(grpc), "--resp-port", String(resp), "--resp-password", respPassword],
    { stdio: ["ignore", "ignore", "inherit"] });
  server.on("exit", (code) => { if (server) console.error(`conformance: local server exited (${code})`); });
  const deadline = Date.now() + 30_000;
  for (;;) {
    if ((await portOpen(http)) && (await portOpen(grpc)) && (await portOpen(resp))) break;
    if (Date.now() > deadline) fail("local server did not open its ports within 30 s");
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log(`conformance: local Node 0.5 server on http ${http}, grpc ${grpc}, resp ${resp}`);
  return {
    SSDISKDB_URL: `ssdiskdb://${key}@127.0.0.1:${http}/conformance-main`,
    SSDISKDB_API_KEY: key,
    SSDISKDB_GRPC_URL: `ssdiskdb+grpc://${key}@127.0.0.1:${grpc}/conformance-main`,
    SSDISKDB_REDIS_URL: `redis://conformance-main:${key}@127.0.0.1:${resp}`,
    SSDISKDB_OTHER_URL: `ssdiskdb://${otherKey}@127.0.0.1:${http}/conformance-other`,
    SSDISKDB_OTHER_GRPC_URL: `ssdiskdb+grpc://${otherKey}@127.0.0.1:${grpc}/conformance-other`,
    SSDISKDB_REDIS_MAIN_URL: `redis://:${respPassword}@127.0.0.1:${resp}`,
  };
}

/**
 * Starts ssdiskdb-server on a temporary folder whose 0.5 sample config registers two server IDs,
 * or on --path (the release drill's own copy, where the same two are registered). Another program
 * can take a port between freePort() and the server's start, so it tries again with other ports.
 */
async function startRust() {
  for (let left = 3; ; left--) {
    const env = await tryRust();
    if (env) return env;
    if (left === 1) fail("ssdiskdb-server did not open its ports");
    console.log("conformance: ssdiskdb-server did not start; trying other ports");
  }
}

async function tryRust() {
  const given = args[rustAt + 1];
  const exe = resolve(given && !given.startsWith("--") ? given : join(root, "engine", "target", "debug", isWin ? "ssdiskdb-server.exe" : "ssdiskdb-server"));
  if (!existsSync(exe)) fail(`${exe} not found: build the engine (cargo build -p ssdb-server) or pass its path`);
  if (localPath && !existsSync(join(resolve(localPath), "CURRENT"))) fail(`--path ${localPath} holds no database`);
  if (!localPath) {
    serverDir = mkdtempSync(join(tmpdir(), "ssdiskdb-conformance-"));
    copyFileSync(join(root, "conformance", "corpus", "sqlite", "v0.5-config.sqlite"), join(serverDir, "ssdiskdb-config.sqlite"));
  }
  const [http, grpc, resp] = [await freePort(), await freePort(), await freePort()];
  const respPassword = randomBytes(16).toString("hex");
  server = spawn(exe, ["--path", localPath ? resolve(localPath) : serverDir, "--host", "127.0.0.1", "--port", String(http), "--grpc-port", String(grpc),
    "--admin-port", "0", "--resp-port", String(resp), "--resp-password", respPassword],
    { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NO_COLOR: "1" } });
  server.on("exit", (code) => { if (server) console.error(`conformance: ssdiskdb-server exited (${code})`); });
  const deadline = Date.now() + 30_000;
  while (!((await portOpen(http)) && (await portOpen(grpc)) && (await portOpen(resp)))) {
    if (Date.now() > deadline || server.exitCode !== null) { await stopLocal(); return undefined; }
    await new Promise((r) => setTimeout(r, 100));
  }
  console.log(`conformance: ${exe} on http ${http}, grpc ${grpc}, resp ${resp}`);
  const [key, otherKey] = ["ssdb_corpus_app_a_0000000000000001", "ssdb_corpus_ipv6_000000000000000002"];
  return {
    SSDISKDB_URL: `ssdiskdb://${key}@127.0.0.1:${http}/app-a`,
    SSDISKDB_API_KEY: key,
    SSDISKDB_GRPC_URL: `ssdiskdb+grpc://${key}@127.0.0.1:${grpc}/app-a`,
    SSDISKDB_REDIS_URL: `redis://app-a:${key}@127.0.0.1:${resp}`,
    SSDISKDB_OTHER_URL: `ssdiskdb://${otherKey}@127.0.0.1:${http}/::1`,
    SSDISKDB_OTHER_GRPC_URL: `ssdiskdb+grpc://${otherKey}@127.0.0.1:${grpc}/::1`,
    SSDISKDB_REDIS_MAIN_URL: `redis://:${respPassword}@127.0.0.1:${resp}`,
  };
}

async function stopLocal() {
  if (server) {
    const child = server;
    server = undefined;
    // Windows keeps the LevelDB files locked until the child actually exits.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill();
      await exited;
    }
  }
  if (serverDir) { try { rmSync(serverDir, { recursive: true, force: true }); } catch {} serverDir = undefined; }
}

/** Fills every variable the suites read from SSDISKDB_URL and SSDISKDB_API_KEY. */
function deriveEnv(input) {
  const url = input.SSDISKDB_URL, key = input.SSDISKDB_API_KEY;
  if (!url || !key) fail("set SSDISKDB_URL and SSDISKDB_API_KEY, or pass --local or --rust");
  let u;
  try { u = new URL(url); } catch { fail(`SSDISKDB_URL is not a URL: ${url}`); }
  const id = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!id) fail("SSDISKDB_URL has no server ID (the path after the host)");
  const host = u.hostname;
  // Put the API key in the URI if the caller left it out.
  const http = u.username ? url : url.replace("://", `://${encodeURIComponent(key)}@`);
  const out = {
    SSDISKDB_URL: http,
    SSDISKDB_API_KEY: key,
    SSDISKDB_SERVER_ID: id,
    SSDISKDB_GRPC_URL: input.SSDISKDB_GRPC_URL || `ssdiskdb+grpc://${key}@${host}:8972/${id}`,
    SSDISKDB_REDIS_URL: input.SSDISKDB_REDIS_URL || `redis://${id}:${key}@${host}:6379`,
    SSDISKDB_EMBEDDED: "0",
  };
  out.REDIS_URL = out.SSDISKDB_REDIS_URL; // the "test" suites read REDIS_URL as the server-ID login
  if (input.SSDISKDB_REDIS_MAIN_URL) out.SSDISKDB_REDIS_MAIN_URL = input.SSDISKDB_REDIS_MAIN_URL;
  if (input.SSDISKDB_OTHER_GRPC_URL) out.SSDISKDB_OTHER_GRPC_URL = input.SSDISKDB_OTHER_GRPC_URL;
  if (input.SSDISKDB_OTHER_URL) {
    const o = new URL(input.SSDISKDB_OTHER_URL);
    out.SSDISKDB_OTHER_URL = input.SSDISKDB_OTHER_URL;
    out.SSDISKDB_OTHER_SERVER_ID = decodeURIComponent(o.pathname.replace(/^\//, ""));
    out.SSDISKDB_OTHER_API_KEY = decodeURIComponent(o.username);
  }
  return out;
}

/** The variables of one suite, with the URI of its transport. */
function suiteEnv(suite) {
  if (!suite.transport) return env;
  if (suite.transport === "http") {
    // In the 1.0 SDKs a plain ssdiskdb:// URI means gRPC; before, it was HTTP and +http did not exist.
    const http = (url) => (client === "local" && url ? url.replace(/^ssdiskdb:/, "ssdiskdb+http:") : url ?? "");
    return { ...env, SSDISKDB_TRANSPORT: "http", SSDISKDB_URL: http(env.SSDISKDB_URL), SSDISKDB_OTHER_URL: http(env.SSDISKDB_OTHER_URL) };
  }
  // ssdiskdb+grpc://host:port is plaintext; so is the plain URI, on this computer or with ?tls=false.
  const plain = (url) => {
    if (!url) return "";
    const uri = url.replace("ssdiskdb+grpc://", "ssdiskdb://");
    return /@(127\.|localhost|\[::1\])/.test(uri) || uri.includes("?") ? uri : `${uri}?tls=false`;
  };
  return { ...env, SSDISKDB_TRANSPORT: "grpc", SSDISKDB_URL: plain(env.SSDISKDB_GRPC_URL), SSDISKDB_OTHER_URL: plain(env.SSDISKDB_OTHER_GRPC_URL) };
}

process.once("SIGINT", async () => { await stopLocal(); process.exit(130); });

const input = local ? await startLocal() : rust ? await startRust() : process.env;
const env = deriveEnv(input);
const wanted = (process.env.CONFORMANCE_SUITES || "").split(",").map((s) => s.trim()).filter(Boolean);
const suites = wanted.length ? SUITES.filter((s) => wanted.includes(s.name)) : SUITES;
if (wanted.length && suites.length !== wanted.length) fail(`unknown suite in CONFORMANCE_SUITES; known: ${SUITES.map((s) => s.name).join(", ")}`);

const results = [];
try {
  for (const s of suites) {
    const cwd = join(testDir, s.cwd);
    console.log(`\n=== ${s.name} (test/${s.cwd}) ===`);
    if (!(await s.install(cwd))) { results.push([s.name, false]); continue; }
    const [cmd, argv] = s.cmd();
    const code = await run(cmd, argv, { cwd, env: { ...process.env, ...suiteEnv(s), ...extraEnv } });
    results.push([s.name, code === 0]);
  }
} finally {
  await stopLocal();
}

console.log("\n=== conformance summary ===");
for (const [name, ok] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
