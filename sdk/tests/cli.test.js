const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { connect, tempDir } = require("./helpers.cjs");
const { DATA_OPERATIONS } = require("../dist/cjs/core/operation-catalog.js");

const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");

function runCli(args, extra = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", ...extra });
}

test("ssdiskdb --version prints the package version, from any working directory", () => {
  const { version } = require("../package.json");
  for (const cwd of [path.resolve(__dirname, ".."), require("node:os").tmpdir()]) {
    const result = spawnSync(process.execPath, [cli, "--version"], { cwd, encoding: "utf8" });
    assert.equal(result.stdout.trim(), `ssdiskdb ${version}`, cwd);
  }
});

test("CLI help unknown command ttl expire persist and server list", async () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /ssdiskdb <command>/);

  const helpAlias = runCli(["help"]);
  assert.equal(helpAlias.status, 0);

  const unknown = runCli(["not-a-command"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr + unknown.stdout, /Unknown command/);

  const storagePath = tempDir("ssdiskdb-cli-");
  try {
    const db = await connect({ storagePath });
    await db.set("session", "alive", { ttl: 15_000 });
    await db.close();

    const ttl = runCli(["ttl", "session", "--path", storagePath]);
    assert.equal(ttl.status, 0, ttl.stderr);
    assert.ok(Number(ttl.stdout.trim()) >= 0);

    const expire = runCli(["expire", "session", "20000", "--path", storagePath]);
    assert.equal(expire.status, 0, expire.stderr);
    assert.equal(expire.stdout.trim(), "true");

    const persist = runCli(["persist", "session", "--path", storagePath]);
    assert.equal(persist.status, 0, persist.stderr);
    assert.equal(persist.stdout.trim(), "true");

    const list = runCli(["server", "list", "--path", storagePath]);
    assert.equal(list.status, 0, list.stderr);
    assert.match(list.stdout, /Allowed Remote Servers/);

    const added = runCli(["server", "add", "app-a", "ssdb_custom_key_abcdef1234", "--path", storagePath]);
    assert.equal(added.status, 0, added.stderr);
    const masked = runCli(["server", "list", "--path", storagePath]);
    assert.equal(masked.status, 0, masked.stderr);
    assert.match(masked.stdout, /app-a/);
    assert.doesNotMatch(masked.stdout, /ssdb_custom_key_abcdef1234/, "server list must not print API keys by default");
    assert.match(masked.stdout, /ssdb_…1234/);
    const shown = runCli(["server", "list", "--show-keys", "--path", storagePath]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /ssdb_custom_key_abcdef1234/);
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

test("CLI exposes typed data operations and requires confirmation for destructive calls", async () => {
  const storagePath = tempDir("ssdiskdb-cli-operations-");
  try {
    const methods = runCli(["db", "methods"]);
    assert.equal(methods.status, 0, methods.stderr);
    assert.match(methods.stdout, /hset/);
    assert.match(methods.stdout, /jsonset/);

    const set = runCli(["db", "call", "set", '["cli:key","value"]', "--path", storagePath]);
    assert.equal(set.status, 0, set.stderr);

    const get = runCli(["db", "call", "get", '["cli:key"]', "--path", storagePath]);
    assert.equal(get.status, 0, get.stderr);
    assert.equal(get.stdout.trim(), '"value"');

    const deleteWithoutConfirmation = runCli(["db", "call", "del", '["cli:key"]', "--path", storagePath]);
    assert.equal(deleteWithoutConfirmation.status, 1);
    assert.match(deleteWithoutConfirmation.stderr, /requires --yes/);

    const deleteWithConfirmation = runCli(["db", "call", "del", '["cli:key"]', "--yes", "--path", storagePath]);
    assert.equal(deleteWithConfirmation.status, 0, deleteWithConfirmation.stderr);
    assert.equal(deleteWithConfirmation.stdout.trim(), "1");
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

test("db call rateLimit", () => {
  const storagePath = tempDir("ssdiskdb-cli-ratelimit-");
  try {
    const call = runCli(["db", "call", "rateLimit", '["k",{"limit":1,"period":1000}]', "--path", storagePath]);
    assert.equal(call.status, 0, call.stderr);
    assert.match(call.stdout, /"?allowed"?: true/);
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

test("operation catalog contains only callable public client methods", async (t) => {
  const { db } = await require("./helpers.cjs").openDb(t);
  for (const operation of DATA_OPERATIONS) {
    assert.equal(typeof db[operation.name], "function", `${operation.name} must exist on SSDiskDBClient`);
  }
});
