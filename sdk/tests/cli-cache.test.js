const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { tempDir } = require("./helpers.cjs");

const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** Runs `ssdiskdb start` until the test ends; resolves once the gRPC listener is up. */
async function startServer(t, extraArgs, env = {}) {
  const storagePath = tempDir("ssdiskdb-cli-cache-");
  const port = await freePort();
  const grpcPort = await freePort();
  const child = spawn(process.execPath, [cli, "start", "--path", storagePath, "--port", String(port), "--grpc-port", String(grpcPort), ...extraArgs], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SSDISKDB_USERNAME: "owner", SSDISKDB_PASSWORD: "owner-password", ...env }
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("close", resolve));
    }
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  let output = "";
  await new Promise((resolve, reject) => {
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      if (/gRPC server is listening/.test(output)) resolve();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.once("close", (status) => reject(new Error(`start exited with ${status}:\n${output}`)));
  });
  const stats = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/stats`, {
      headers: { Authorization: `Basic ${Buffer.from("owner:owner-password").toString("base64")}` }
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const call = (...args) => runCli(["db", "call", ...args, "--path", storagePath, "--yes"]);
  return { stats, call, output: () => output };
}

test("start --cache keeps hot keys in RAM: reads hit the LRU cache", async (t) => {
  const server = await startServer(t, ["--cache", "100"]);
  assert.match(server.output(), /LRU cache: up to 100 entries/);
  assert.equal((await server.call("set", '["hot","v"]')).status, 0);
  for (let read = 0; read < 3; read++) assert.match((await server.call("get", '["hot"]')).stdout, /v/);
  const stats = await server.stats();
  assert.ok(stats.cacheHits >= 2, `cacheHits ${stats.cacheHits}`);
});

test("SSDISKDB_CACHE_ENTRIES enables the cache too (for Docker)", async (t) => {
  const server = await startServer(t, [], { SSDISKDB_CACHE_ENTRIES: "50" });
  assert.match(server.output(), /LRU cache: up to 50 entries/);
});

test("without --cache the server makes no cache lookups", async (t) => {
  const server = await startServer(t, []);
  await server.call("set", '["cold","v"]');
  await server.call("get", '["cold"]');
  const stats = await server.stats();
  assert.equal(stats.cacheHits + stats.cacheMisses, 0);
});

test("start refuses a --cache size that isn't a positive whole number", async () => {
  for (const bad of ["0", "-5", "lots", "1.5"]) {
    const result = await runCli(["start", "--path", tempDir("ssdiskdb-cli-cache-bad-"), "--cache", bad]);
    assert.equal(result.status, 1, `--cache ${bad}`);
    assert.match(result.stderr, /--cache/);
  }
});
