const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { tempDir } = require("./helpers.cjs");

const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

// Async on purpose: spawnSync would block this process's event loop while the
// CLI runs, and fetch could then reuse a keep-alive socket the server had
// already closed ("fetch failed").
function runCli(args, extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), extra.timeout ?? 30_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(extra.input ?? "");
  });
}

function startServer(storagePath, port) {
  const child = spawn(process.execPath, [cli, "start", "--port", String(port), "--grpc-port", "0", "--path", storagePath], {
    env: { ...process.env, SSDISKDB_USERNAME: "", SSDISKDB_PASSWORD: "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`start timed out:\n${output}`)), 20_000);
    const onData = (chunk) => {
      output += chunk;
      if (output.includes("Press Ctrl+C")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`start exited with ${code}:\n${output}`));
    });
  });
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill();
  });
  return { ready, stop, output: () => output };
}

async function login(base, username, password) {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  return response;
}

test("CLI and dashboard work on the same database at the same time", async (t) => {
  const storagePath = tempDir("ssdiskdb-multi-");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(storagePath, port);
  t.after(async () => {
    await server.stop();
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  await server.ready;
  assert.match(server.output(), /forwarded to this server/);

  // Admin account created from the CLI while the server is running.
  const credentials = await runCli(["credentials", "--username", "owner", "--password", "owner-password", "--path", storagePath]);
  assert.equal(credentials.status, 0, credentials.stderr + credentials.stdout);
  assert.match(credentials.stdout, /Admin account created/);

  const adminLogin = await login(base, "owner", "owner-password");
  assert.equal(adminLogin.status, 200);
  const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];

  // Data written by the CLI is visible to the dashboard, and the reverse.
  const set = await runCli(["db", "call", "set", '["shared:key",{"from":"cli"}]', "--path", storagePath]);
  assert.equal(set.status, 0, set.stderr);
  const viaDashboard = await fetch(`${base}/api/operations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ method: "get", args: ["shared:key"] })
  });
  assert.deepEqual((await viaDashboard.json()).result, { from: "cli" });

  await fetch(`${base}/api/operations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ method: "set", args: ["from:dashboard", 42] })
  });
  const get = await runCli(["db", "call", "get", '["from:dashboard"]', "--path", storagePath]);
  assert.equal(get.status, 0, get.stderr);
  assert.equal(get.stdout.trim(), "42");

  const missing = await runCli(["db", "call", "get", '["does-not-exist"]', "--path", storagePath]);
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(missing.stdout.trim(), "undefined");

  // Destructive calls still need --yes, and the server enforces it too.
  const del = await runCli(["db", "call", "del", '["shared:key"]', "--path", storagePath]);
  assert.equal(del.status, 1);
  const delYes = await runCli(["db", "call", "del", '["shared:key"]', "--yes", "--path", storagePath]);
  assert.equal(delYes.status, 0, delYes.stderr);

  // TTL commands are forwarded as well.
  assert.equal((await runCli(["expire", "from:dashboard", "60000", "--path", storagePath])).stdout.trim(), "true");
  assert.ok(Number((await runCli(["ttl", "from:dashboard", "--path", storagePath])).stdout.trim()) > 0);
  assert.equal((await runCli(["persist", "from:dashboard", "--path", storagePath])).stdout.trim(), "true");

  // Allowed servers added from the CLI can connect at once.
  const add = await runCli(["server", "add", "edge-1", "edge-1-api-key", "--path", storagePath]);
  assert.equal(add.status, 0, add.stderr);
  const servers = await (await fetch(`${base}/api/servers`, { headers: { Cookie: adminCookie } })).json();
  assert.ok(servers.some((entry) => entry.address === "edge-1" && entry.apiKey === "edge-1-api-key"));
  const handshake = await fetch(`${base}/api/handshake`, {
    headers: { "X-API-Key": "edge-1-api-key", "X-Server-Id": "edge-1" }
  });
  assert.equal(handshake.status, 200);
  const list = await runCli(["server", "list", "--path", storagePath]);
  assert.match(list.stdout, /edge-1/);

  // Sub-accounts created from the CLI can sign in; removing one ends its session.
  const create = (await runCli([
    "subaccount", "create", "--username", "reader", "--password", "reader-password", "--role", "junior", "--path", storagePath
  ], { input: "owner-password\n" }));
  assert.equal(create.status, 0, create.stderr + create.stdout);
  const readerLogin = await login(base, "reader", "reader-password");
  assert.equal(readerLogin.status, 200);
  const readerCookie = readerLogin.headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(`${base}/api/keys`, { headers: { Cookie: readerCookie } })).status, 200);

  const remove = await runCli(["subaccount", "remove", "reader", "--path", storagePath], { input: "owner-password\n" });
  assert.equal(remove.status, 0, remove.stderr + remove.stdout);
  assert.equal((await fetch(`${base}/api/keys`, { headers: { Cookie: readerCookie } })).status, 401);

  const removeAgain = await runCli(["subaccount", "remove", "reader", "--path", storagePath], { input: "owner-password\n" });
  assert.equal(removeAgain.status, 1);
  assert.match(removeAgain.stderr, /not found/);

  // Changing the admin account from the CLI applies immediately.
  const rename = await runCli(["credentials", "--username", "new-owner", "--password", "new-owner-password", "--path", storagePath]);
  assert.match(rename.stdout, /Admin account updated/);
  assert.equal((await fetch(`${base}/api/keys`, { headers: { Cookie: adminCookie } })).status, 401);
  assert.equal((await login(base, "new-owner", "new-owner-password")).status, 200);

  // A second server cannot open the same folder.
  const second = await runCli(["start", "--port", String(await freePort()), "--grpc-port", "0", "--path", storagePath]);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /already running/);
});

test("dashboard sessions survive a server restart", async (t) => {
  const storagePath = tempDir("ssdiskdb-session-restart-");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await runCli(["credentials", "--username", "owner", "--password", "owner-password", "--path", storagePath])).status, 0);
  let server = startServer(storagePath, port);
  t.after(async () => {
    await server.stop();
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  await server.ready;
  const cookie = (await login(base, "owner", "owner-password")).headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(`${base}/api/keys`, { headers: { Cookie: cookie } })).status, 200);
  await server.stop();
  server = startServer(storagePath, port);
  await server.ready;
  assert.equal((await fetch(`${base}/api/keys`, { headers: { Cookie: cookie } })).status, 200);
  const logout = await fetch(`${base}/api/logout`, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(`${base}/api/keys`, { headers: { Cookie: cookie } })).status, 401);
});
