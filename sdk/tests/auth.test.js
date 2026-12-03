const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const vm = require("node:vm");
const { openDb } = require("./helpers.cjs");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

test("dashboard API keys reject missing invalid and allow valid credentials", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const apiKey = `ci-${process.pid}-${Date.now()}`;
  await db.config.upsertServer("auth-client", { registeredAt: Date.now(), apiKey, status: "allowed" });

  const unauth = await fetch(`http://127.0.0.1:${port}/api/keys`);
  assert.equal(unauth.status, 401);

  await assert.rejects(
    require("./helpers.cjs").connect({
      remoteUrl: `http://127.0.0.1:${port}`,
      apiKey: "invalid-ci-key",
      serverId: "auth-client"
    }),
    /Forbidden/
  );

  const client = await require("./helpers.cjs").connect({
    remoteUrl: `http://127.0.0.1:${port}`,
    apiKey,
    serverId: "auth-client"
  });
  t.after(async () => { await client.close(); });
  await client.set("k", "ok");
  assert.equal(await client.get("k"), "ok");
  const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");
  const remoteCall = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      cli,
      "db",
      "call",
      "set",
      '["cli-remote","ok"]',
      "--remote",
      `http://127.0.0.1:${port}`,
      "--apiKey",
      apiKey,
      "--serverId",
      "auth-client"
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Timed out waiting for the remote CLI data call"));
    }, 15_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (status) => {
      clearTimeout(timeout);
      resolve({ status, stdout, stderr });
    });
  });
  assert.equal(remoteCall.status, 0, remoteCall.stderr);
  assert.equal(await client.get("cli-remote"), "ok");

  await client.lpush("queue", ["remote"]);
  await client.pfadd("members", ["alice"]);
  await db.lpush("local-queue", ["local"]);
  const page = await client.getAllKeysPage({ limit: 20 });
  assert.ok(page.entries.some((entry) => entry.key === "l:queue"));
  assert.ok(page.entries.some((entry) => entry.key === "pf:members"));
  assert.equal(page.entries.some((entry) => entry.key === "l:local-queue"), false);

  const forbiddenRpc = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
      "X-Server-Id": "auth-client"
    },
    body: JSON.stringify({ action: "getCredentials", args: [] })
  });
  assert.equal(forbiddenRpc.status, 400);
  assert.equal((await forbiddenRpc.text()).includes("passwordHash"), false);

  await client.flush();
  assert.deepEqual((await client.getAllKeysPage({ limit: 20 })).entries, []);
  assert.deepEqual(await db.lrange("local-queue", 0, -1), ["local"]);
});

test("dashboard key paging, operation execution, and junior authorization", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  await db.setCredentials("manoj", crypto.createHash("sha256").update("manoj").digest("hex"));
  await db.set("page:a", "a");
  await db.set("page:b", "b");
  await db.set("page:c", "c");
  await db.hset("profile", "role", "admin");
  await db.lpush("events", ["created"]);

  async function login(username, password) {
    const response = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  }

  const adminCookie = await login("manoj", "manoj");
  const dashboardHtml = await (await fetch(`http://127.0.0.1:${port}/`, {
    headers: { Cookie: adminCookie }
  })).text();
  const scripts = [...dashboardHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0);
  for (const [, script] of scripts) assert.doesNotThrow(() => new vm.Script(script));

  const firstUrl = new URL(`http://127.0.0.1:${port}/api/keys`);
  firstUrl.search = new URLSearchParams({ limit: "2" }).toString();
  const first = await fetch(firstUrl, { headers: { Cookie: adminCookie } });
  assert.equal(first.status, 200);
  const firstPage = await first.json();
  assert.equal(firstPage.entries.length, 2);
  assert.ok(firstPage.cursor);

  const secondUrl = new URL(`http://127.0.0.1:${port}/api/keys`);
  secondUrl.search = new URLSearchParams({ limit: "2", cursor: firstPage.cursor }).toString();
  const secondPage = await (await fetch(secondUrl, { headers: { Cookie: adminCookie } })).json();
  assert.equal(secondPage.entries.length, 2);
  assert.equal(new Set([...firstPage.entries, ...secondPage.entries].map((entry) => entry.rawKey)).size, 4);
  const listUrl = new URL(`http://127.0.0.1:${port}/api/keys`);
  listUrl.search = new URLSearchParams({ limit: "10", type: "list", namespace: "Local" }).toString();
  const listPage = await (await fetch(listUrl, { headers: { Cookie: adminCookie } })).json();
  assert.deepEqual(listPage.entries.map((entry) => [entry.type, entry.key]), [["list", "events"]]);

  const operationList = await fetch(`http://127.0.0.1:${port}/api/operations`, {
    headers: { Cookie: adminCookie }
  });
  assert.equal(operationList.status, 200);
  assert.ok((await operationList.json()).some((operation) => operation.name === "lpush"));

  const writeResult = await fetch(`http://127.0.0.1:${port}/api/operations`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "set", args: ["workbench:key", "value"] })
  });
  assert.equal(writeResult.status, 200);
  assert.equal(await db.get("workbench:key"), "value");

  const missingConfirmation = await fetch(`http://127.0.0.1:${port}/api/operations`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "del", args: ["workbench:key"] })
  });
  assert.equal(missingConfirmation.status, 400);

  db.config.upsertSubaccount("junior-ci", crypto.createHash("sha256").update("junior-pass").digest("hex"), "junior");
  const juniorCookie = await login("junior-ci", "junior-pass");
  const deniedWrite = await fetch(`http://127.0.0.1:${port}/api/operations`, {
    method: "POST",
    headers: { Cookie: juniorCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "set", args: ["blocked:key", "value"] })
  });
  assert.equal(deniedWrite.status, 403);

  const deniedAdministration = await fetch(`http://127.0.0.1:${port}/api/subaccounts`, {
    method: "POST",
    headers: { Cookie: juniorCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "not-admin",
      password: "pass",
      role: "junior",
      adminPassword: "manoj"
    })
  });
  assert.equal(deniedAdministration.status, 403);
  assert.equal(db.config.getSubaccount("not-admin"), undefined);
});
