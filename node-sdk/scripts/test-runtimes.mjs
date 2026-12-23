#!/usr/bin/env node
// Step 10.3: the 1.0 client on Node, Bun and Deno against a disposable Rust
// server (ssdiskdb-server), over the canonical ssdiskdb:// URI (gRPC), the
// ssdiskdb+http:// alias and the plain URI with { type: "http" } (step 10.4),
// plus the REST examples with plain fetch.
//
//   npm run build && node scripts/test-runtimes.mjs [path/to/ssdiskdb-server] [--runtimes node,bun,deno]
//
// The server defaults to ../engine/target/debug/ssdiskdb-server. Its folder
// starts from the 0.5 sample config (conformance/corpus/sqlite), which
// registers server ID app-a with a known test key.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const sdkDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(sdkDir, "..");
const isWin = process.platform === "win32";
const args = process.argv.slice(2);
const at = args.indexOf("--runtimes");
const runtimes = (at >= 0 ? args.splice(at, 2)[1] : "node,bun,deno").split(",").map((s) => s.trim()).filter(Boolean);
const exe = resolve(args[0] ?? join(root, "engine", "target", "debug", isWin ? "ssdiskdb-server.exe" : "ssdiskdb-server"));
if (!existsSync(exe)) fail(`${exe} not found: build the engine (cargo build -p ssdb-server) or pass its path`);
if (!existsSync(join(sdkDir, "dist", "esm", "index.js"))) fail("dist/ is missing: run npm run build first");

function fail(message) {
  console.error(`test-runtimes: ${message}`);
  process.exit(2);
}

const folder = mkdtempSync(join(tmpdir(), "ssdb-node-sdk-"));
copyFileSync(join(root, "conformance", "corpus", "sqlite", "v0.5-config.sqlite"), join(folder, "ssdiskdb-config.sqlite"));
const server = spawn(exe, ["--path", folder, "--host", "127.0.0.1", "--port", "0", "--grpc-port", "0", "--admin-port", "0"],
  { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, NO_COLOR: "1" } });
let code = 1;
try {
  const firstLine = await new Promise((resolveLine, reject) => {
    const lines = createInterface({ input: server.stdout });
    // Warnings and memory limits may come before it.
    lines.on("line", (line) => { if (line.includes("engine started")) resolveLine(line); });
    server.once("exit", (c) => reject(new Error(`ssdiskdb-server exited (${c}) before it was ready`)));
    setTimeout(() => reject(new Error("ssdiskdb-server did not start within 30 s")), 30_000);
  });
  server.stdout.resume();
  const http = /address=127\.0\.0\.1:(\d+)/.exec(firstLine)?.[1];
  const grpc = /grpc_address=127\.0\.0\.1:(\d+)/.exec(firstLine)?.[1];
  if (!http || !grpc) throw new Error(`could not read the ports from: ${firstLine}`);
  console.log(`ssdiskdb-server: http ${http}, grpc ${grpc} (${exe})`);

  const key = "ssdb_corpus_app_a_0000000000000001";
  const canonical = `ssdiskdb://${key}@127.0.0.1:${grpc}/app-a`;
  const httpAlias = `ssdiskdb+http://${key}@127.0.0.1:${http}/app-a`;
  // Step 10.4: the plain URI with connect(uri, { type: "http" }).
  const plainHttp = `ssdiskdb://${key}@127.0.0.1:${http}/app-a`;
  const node = pathToFileURL(join(sdkDir, "dist", "esm", "index.js")).href;
  const source = pathToFileURL(join(sdkDir, "mod.ts")).href;
  const deno = ["run", "--node-modules-dir=none", `--config=${join(sdkDir, "deno.json")}`, "--no-lock", "--allow-net", "--allow-env", "--allow-read"];
  // Node runs the built package; Bun and Deno run the TypeScript source, as JSR serves it.
  const commands = {
    node: (file, rest, mod = node) => ["node", [file, mod, ...rest]],
    bun: (file, rest, mod = source) => ["bun", [file, mod, ...rest]],
    deno: (file, rest, mod = source) => ["deno", [...deno, file, mod, ...rest]],
  };
  const results = [];
  for (const runtime of runtimes) {
    const make = commands[runtime];
    if (!make) fail(`unknown runtime ${runtime} (node, bun or deno)`);
    for (const [label, file, rest] of [
      ["feature suite", "tests/runtimes/shared.mjs", [`${runtime}-grpc=${canonical}`, `${runtime}-http=${httpAlias}`, `${runtime}-type-http:http=${plainHttp}`]],
      ["REST examples", "tests/runtimes/rest.mjs", [`http://127.0.0.1:${http}`, "app-a", key, canonical]],
    ]) {
      const [cmd, argv] = make(file, rest);
      console.log(`\n=== ${runtime}: ${label} ===`);
      const run = spawnSync(cmd, argv, { cwd: sdkDir, stdio: "inherit", shell: false });
      if (run.error) console.error(`${cmd}: ${run.error.message}`);
      results.push([`${runtime} ${label}`, run.status === 0]);
    }
  }
  console.log("\n=== summary ===");
  for (const [name, ok] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  code = results.every(([, ok]) => ok) ? 0 : 1;
} catch (error) {
  console.error(`test-runtimes: ${error.message}`);
} finally {
  server.kill();
  await new Promise((r) => (server.exitCode !== null ? r() : server.once("exit", r)));
  try { rmSync(folder, { recursive: true, force: true }); } catch {}
}
process.exit(code);
