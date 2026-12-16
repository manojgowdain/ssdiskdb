const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { openDb, tempDir, connect } = require("./helpers.cjs");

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

function runCli(args, extra = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", ...extra });
}

function basic(username, password) {
  return { Authorization: "Basic " + Buffer.from(`${username}:${password}`).toString("base64") };
}

async function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

test("a fresh database has no built-in dashboard account", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;

  const credentials = await db.getCredentials();
  assert.equal(credentials.username, "");
  assert.equal(credentials.passwordHash, "");

  const legacyLogin = await postJson(`${base}/api/login`, { username: "manoj", password: "manoj" });
  assert.equal(legacyLogin.status, 409);
  const legacyBody = await legacyLogin.json();
  assert.equal(legacyBody.setupRequired, true);
  assert.match(legacyBody.error, /admin account/i);

  const legacyBasic = await fetch(`${base}/api/keys`, { headers: basic("manoj", "manoj") });
  assert.equal(legacyBasic.status, 401);
  assert.equal((await legacyBasic.json()).setupRequired, true);

  const emptyBasic = await fetch(`${base}/api/keys`, { headers: basic("", "") });
  assert.equal(emptyBasic.status, 401);

  // The React dashboard shows its setup screen when /api/session says so.
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<div id="root">/);
  assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { setupRequired: true, authenticated: false });

  assert.equal(typeof db.getDashboardSetupToken(), "string");
  assert.ok(db.getDashboardSetupToken().length >= 32);
});

test("dashboard setup requires the one-time token and creates the admin account", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  const token = db.getDashboardSetupToken();

  const missingToken = await postJson(`${base}/api/setup`, { username: "owner", password: "correct-horse" });
  assert.equal(missingToken.status, 403);

  const wrongToken = await postJson(`${base}/api/setup`, { token: "nope", username: "owner", password: "correct-horse" });
  assert.equal(wrongToken.status, 403);

  const shortPassword = await postJson(`${base}/api/setup`, { token, username: "owner", password: "short" });
  assert.equal(shortPassword.status, 400);
  assert.match((await shortPassword.json()).error, /8 characters/);

  const colonName = await postJson(`${base}/api/setup`, { token, username: "own:er", password: "correct-horse" });
  assert.equal(colonName.status, 400);

  const created = await postJson(`${base}/api/setup`, { token, username: "owner", password: "correct-horse" });
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.username, "owner");
  assert.equal(createdBody.role, "admin");
  const cookie = created.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^session=/);

  const keysWithSession = await fetch(`${base}/api/keys`, { headers: { Cookie: cookie } });
  assert.equal(keysWithSession.status, 200);

  assert.equal(db.getDashboardSetupToken(), undefined);
  const stored = await db.getCredentials();
  assert.equal(stored.username, "owner");

  const replay = await postJson(`${base}/api/setup`, { token, username: "attacker", password: "attacker-password" });
  assert.equal(replay.status, 409);
  assert.equal((await db.getCredentials()).username, "owner");

  const login = await postJson(`${base}/api/login`, { username: "owner", password: "correct-horse" });
  assert.equal(login.status, 200);

  const basicAuth = await fetch(`${base}/api/keys`, { headers: basic("owner", "correct-horse") });
  assert.equal(basicAuth.status, 200);

  assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { setupRequired: false, authenticated: false });
});

test("concurrent dashboard setup requests create exactly one admin account", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  const token = db.getDashboardSetupToken();

  const responses = await Promise.all(["first", "second", "third"].map((username) =>
    postJson(`${base}/api/setup`, { token, username, password: "correct-horse" })
  ));
  const statuses = responses.map((response) => response.status).sort();
  assert.deepEqual(statuses, [200, 409, 409]);
});

test("CLI credentials creates the first admin account before the dashboard is used", async () => {
  const storagePath = tempDir("ssdiskdb-cli-setup-");
  try {
    const tooShort = runCli(["credentials", "--username", "owner", "--password", "short", "--path", storagePath]);
    assert.equal(tooShort.status, 1);
    assert.match(tooShort.stderr, /8 characters/);

    const created = runCli(["credentials", "--username", "owner", "--password", "correct-horse", "--path", storagePath]);
    assert.equal(created.status, 0, created.stderr);
    assert.match(created.stdout, /Admin account created/);

    const updated = runCli(["credentials", "--username", "owner", "--password", "battery-staple", "--path", storagePath]);
    assert.equal(updated.status, 0, updated.stderr);
    assert.match(updated.stdout, /Admin account updated/);

    const db = await connect({ storagePath });
    try {
      assert.equal((await db.getCredentials()).username, "owner");
    } finally {
      await db.close();
    }
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

test("CLI sub-account commands ask for the admin account to be created first", () => {
  const storagePath = tempDir("ssdiskdb-cli-subaccount-");
  try {
    const create = runCli([
      "subaccount", "create", "--username", "junior", "--password", "junior-password", "--path", storagePath
    ], { input: "" });
    assert.equal(create.status, 1);
    assert.match(create.stderr, /No admin account exists/);
    assert.match(create.stderr, /ssdiskdb credentials/);

    const remove = runCli(["subaccount", "remove", "junior", "--path", storagePath], { input: "" });
    assert.equal(remove.status, 1);
    assert.match(remove.stderr, /No admin account exists/);
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

function startCli(args, env = {}) {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI start timed out:\n${output}`)), 20_000);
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
      reject(new Error(`CLI exited early with ${code}:\n${output}`));
    });
  });
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill();
  });
  return { ready, stop, output: () => output };
}

test("CLI start asks for an admin account instead of printing default credentials", async (t) => {
  const storagePath = tempDir("ssdiskdb-cli-start-");
  const port = await freePort();
  const server = startCli(["start", "--port", String(port), "--grpc-port", "0", "--path", storagePath], {
    SSDISKDB_USERNAME: "",
    SSDISKDB_PASSWORD: ""
  });
  t.after(async () => {
    await server.stop();
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  await server.ready;
  const output = server.output();
  assert.doesNotMatch(output, /Default credentials|manoj \/ manoj/);
  assert.match(output, /No admin account exists yet/);
  assert.match(output, new RegExp(`http://localhost:${port}/setup\\?token=[A-Za-z0-9_-]{32,}`));
  assert.match(output, /ssdiskdb credentials --username/);
});

test("CLI start bootstraps the admin from environment variables without a setup token", async (t) => {
  const storagePath = tempDir("ssdiskdb-cli-env-");
  const port = await freePort();
  const server = startCli(["start", "--port", String(port), "--grpc-port", "0", "--path", storagePath], {
    SSDISKDB_USERNAME: "env-admin",
    SSDISKDB_PASSWORD: "env-password-123"
  });
  t.after(async () => {
    await server.stop();
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  await server.ready;
  const output = server.output();
  assert.match(output, /Initialized admin credentials from SSDISKDB_USERNAME\/SSDISKDB_PASSWORD/);
  assert.doesNotMatch(output, /setup\?token=/);
  assert.match(output, /Credentials configured for user: env-admin/);

  const login = await postJson(`http://127.0.0.1:${port}/api/login`, { username: "env-admin", password: "env-password-123" });
  assert.equal(login.status, 200);
});
