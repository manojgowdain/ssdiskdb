const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const { connect, openDb, tempDir } = require("./helpers.cjs");

const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");
/** Async variant: the server under test runs in this process, so it must keep serving. */
const runAsync = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("close", (status) => resolve({ status, stdout, stderr }));
});
const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env } });

test("CLI backup, verify, restore, export, import, info, health and check on a local folder", async (t) => {
  const storagePath = tempDir("ssdiskdb-cli-maint-");
  const work = tempDir("ssdiskdb-cli-files-");
  t.after(() => {
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const db = await connect({ storagePath });
  await db.set("a", 1);
  await db.zset("z", "m", 2);
  await db.close();

  const env = { SSDISKDB_BACKUP_PASSPHRASE: "a long passphrase" };
  const file = path.join(work, "b.ssdbak");
  const backup = run(["backup", file, "--encrypt", "--path", storagePath, "--json"], env);
  assert.equal(backup.status, 0, backup.stderr);
  assert.equal(JSON.parse(backup.stdout).encrypted, true);
  assert.equal(run(["backup", file, "--encrypt", "--path", storagePath]).status, 1, "--encrypt needs a passphrase");

  const verify = run(["verify", file], env);
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(verify.stdout, /content verified/);

  const refused = run(["restore", file, "--path", storagePath], env);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--yes/);
  const restore = run(["restore", file, "--yes", "--path", storagePath], env);
  assert.equal(restore.status, 0, restore.stderr);
  assert.match(restore.stdout, /Restored 2 records/);

  const exported = path.join(work, "out.jsonl");
  assert.equal(run(["export", exported, "--path", storagePath]).status, 0);
  assert.equal(fs.readFileSync(exported, "utf8").trim().split("\n").length, 2);
  assert.equal(run(["import", exported, "--yes", "--path", storagePath]).status, 0);

  const info = run(["info", "--count-keys", "--path", storagePath]);
  assert.equal(info.status, 0, info.stderr);
  assert.equal(JSON.parse(info.stdout).keys, 2);
  assert.equal(run(["health", "--path", storagePath]).status, 0);
  const check = run(["check", "--path", storagePath]);
  assert.equal(check.status, 0, check.stdout);
  assert.equal(run(["compact", "--path", storagePath]).status, 0);
  assert.equal(run(["repair", "--path", storagePath]).status, 0);
  const scan = run(["scan", "--path", storagePath]);
  assert.match(scan.stdout, /s:a/);
});

test("CLI maintenance commands reach a running server through the control channel", async (t) => {
  const { db, storagePath } = await openDb(t);
  await db.startControlServer();
  await db.set("k", "v");
  const work = tempDir("ssdiskdb-cli-files-");
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const backup = await runAsync(["backup", path.join(work, "live.ssdbak"), "--path", storagePath, "--json"]);
  assert.equal(backup.status, 0, backup.stderr);
  assert.equal(JSON.parse(backup.stdout).records, 1);
  assert.equal((await runAsync(["readonly", "on", "--path", storagePath])).status, 0);
  await assert.rejects(db.set("k", "w"), /READONLY/);
  assert.equal((await runAsync(["readonly", "off", "--path", storagePath])).status, 0);
  await db.set("k", "w");
  assert.equal((await runAsync(["repair", "--path", storagePath])).status, 1, "repair refuses a running database");
});

test("/metrics needs a bearer token or admin session; /health stays public", async (t) => {
  const port = await new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
  const previous = process.env.SSDISKDB_METRICS_TOKEN;
  process.env.SSDISKDB_METRICS_TOKEN = "scrape-token-123";
  t.after(() => { if (previous === undefined) delete process.env.SSDISKDB_METRICS_TOKEN; else process.env.SSDISKDB_METRICS_TOKEN = previous; });
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  await db.set("k", 1);
  assert.equal((await fetch(`http://127.0.0.1:${port}/metrics`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${port}/metrics`, { headers: { Authorization: "Bearer wrong" } })).status, 401);
  const ok = await fetch(`http://127.0.0.1:${port}/metrics`, { headers: { Authorization: "Bearer scrape-token-123" } });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /ssdiskdb_operation_duration_seconds_count\{operation="set"\} 1/);
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "ssdiskdb" });
});
