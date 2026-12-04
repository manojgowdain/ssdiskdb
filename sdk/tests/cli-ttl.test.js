const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { connect, openDb, tempDir } = require("./helpers.cjs");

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

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("ttl/expire/persist read the key and amount positionally, wherever the flags are", async (t) => {
  const storagePath = tempDir("ssdiskdb-cli-ttl-");
  t.after(() => fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const missingKey = await runCli(["ttl", "--path", storagePath]);
  assert.equal(missingKey.status, 1);
  assert.match(missingKey.stderr, /Usage/);
  assert.equal((await runCli(["expire", "--path", storagePath, "k"])).status, 1, "expire needs an amount");

  const db = await connect({ storagePath });
  await db.set("k", "v");
  await db.close();
  assert.equal((await runCli(["expire", "--path", storagePath, "k", "60000"])).stdout.trim(), "true");
  assert.ok(Number((await runCli(["ttl", "--path", storagePath, "k"])).stdout.trim()) > 0);
  assert.equal((await runCli(["persist", "k", "--path", storagePath])).stdout.trim(), "true");
  assert.equal((await runCli(["ttl", "k", "--path", storagePath])).stdout.trim(), "-1");
  const bad = await runCli(["expire", "k", "soon", "--path", storagePath]);
  assert.equal(bad.status, 1);
});

test("ttl/expire/persist work against a remote server like db call", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("edge", { apiKey: "edge-api-key-1" });
  const remote = await connect({ remoteUrl: `http://127.0.0.1:${port}`, apiKey: "edge-api-key-1", serverId: "edge" });
  t.after(() => remote.close());
  await remote.set("rk", "v");
  const flags = ["--remote", `http://127.0.0.1:${port}`, "--apiKey", "edge-api-key-1", "--serverId", "edge"];
  assert.equal((await runCli(["ttl", "rk", ...flags])).stdout.trim(), "-1");
  assert.equal((await runCli(["expire", "rk", "60000", ...flags])).stdout.trim(), "true");
  assert.ok(await remote.pttl("rk") > 0, "the remote key, not a local one, got the TTL");
  assert.equal((await runCli(["persist", ...flags, "rk"])).stdout.trim(), "true");
  assert.equal(await remote.pttl("rk"), -1);
  const noKey = await runCli(["ttl", "--remote", `http://127.0.0.1:${port}`, "--serverId", "edge"]);
  assert.equal(noKey.status, 1);
});

test("malformed JSON bodies are a 400 on every dashboard endpoint", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  db.config.setAdmin("owner", crypto.createHash("sha256").update("owner-password").digest("hex"));
  db.config.upsertServer("json-app", { apiKey: "json-app-key-1" });
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-password" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const session = await (await fetch(`${base}/api/session`, { headers: { Cookie: cookie } })).json().catch(() => ({}));
  const csrf = session.csrfToken;
  const send = (route, method, headers = {}) => fetch(`${base}${route}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie, ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...headers },
    body: "{not json"
  });
  const app = { "X-API-Key": "json-app-key-1", "X-Server-Id": "json-app" };
  for (const [route, method, headers] of [
    ["/api/login", "POST"],
    ["/api/operations", "POST"],
    ["/api/keys", "POST"],
    ["/api/keys", "DELETE"],
    ["/api/servers", "POST"],
    ["/api/subaccounts", "POST"],
    ["/api/rpc", "POST", app],
    ["/api/heartbeat", "POST", app]
  ]) {
    const response = await send(route, method, headers);
    assert.equal(response.status, 400, `${method} ${route} -> ${response.status} ${await response.text()}`);
  }
});
