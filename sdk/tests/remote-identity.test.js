const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { connect, openDb } = require("./helpers.cjs");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startServer(t) {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const rpc = (headers, action, args) => fetch(`http://127.0.0.1:${port}/api/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ action, args })
  });
  return { db, port, rpc };
}

test("an IP-registered key cannot pick another namespace or the root", async (t) => {
  const { db, rpc } = await startServer(t);
  await db.set("root:secret", "only-local");
  await db.set("client:probe-http:tenant-secret", "probe-http-only");
  db.config.upsertServer("probe-http", { apiKey: "probe-http-key-1" });
  db.config.upsertServer("127.0.0.1", { apiKey: "ip-key-123" });

  // "Local" is what clients send when they claim no server ID: identified by IP, never the root keyspace.
  const viaLocal = await rpc({ "X-API-Key": "ip-key-123", "X-Server-Id": "Local" }, "get", ["root:secret"]);
  assert.equal(viaLocal.status, 200);
  assert.deepEqual(await viaLocal.json(), {});
  assert.equal((await rpc({ "X-API-Key": "ip-key-123", "X-Server-Id": "probe-http" }, "get", ["tenant-secret"])).status, 403);

  const own = await rpc({ "X-API-Key": "ip-key-123" }, "set", ["k", 1]);
  assert.equal(own.status, 200);
  assert.equal(await db.get("client:127.0.0.1:k"), 1);

  const ownById = await rpc({ "X-API-Key": "ip-key-123", "X-Server-Id": "127.0.0.1" }, "get", ["k"]);
  assert.deepEqual(await ownById.json(), { result: 1 });

  await rpc({ "X-API-Key": "ip-key-123" }, "flush", []);
  assert.equal(await db.get("root:secret"), "only-local");
  assert.equal(await db.get("client:probe-http:tenant-secret"), "probe-http-only");
  assert.equal(await db.get("client:127.0.0.1:k"), undefined);
});

test("handshake refuses an IP-registered key that names an unregistered server ID", async (t) => {
  const { db, port } = await startServer(t);
  db.config.upsertServer("127.0.0.1", { apiKey: "ip-key-123" });
  const handshake = (serverId) => fetch(`http://127.0.0.1:${port}/api/handshake`, {
    headers: { "X-API-Key": "ip-key-123", ...(serverId ? { "X-Server-Id": serverId } : {}) }
  });
  assert.equal((await handshake("some-other-app")).status, 403);
  assert.equal((await handshake()).status, 200);
});

test("gRPC applies the same identity binding", async (t) => {
  const { db } = await openDb(t);
  await db.set("root:secret", "only-local");
  db.config.upsertServer("127.0.0.1", { apiKey: "ip-key-123" });
  const address = await db.startGrpcServer({ host: "127.0.0.1", port: 0 });
  await assert.rejects(connect(`ssdiskdb+grpc://ip-key-123@${address}/some-other-app`), /UNAUTHENTICATED|PERMISSION_DENIED|Invalid API key/);
  // No server ID claimed ("Local"): the caller is identified by its IP address.
  const own = await connect(`ssdiskdb+grpc://ip-key-123@${address}/Local`);
  t.after(() => own.close());
  assert.equal(await own.get("root:secret"), undefined);
  await own.set("k", "v");
  assert.equal(await db.get("client:127.0.0.1:k"), "v");
});

test("'Local' cannot be registered as a server", async (t) => {
  const { db } = await openDb(t);
  assert.throws(() => db.config.upsertServer("local", { apiKey: "x".repeat(12) }), /reserved/);
  assert.throws(() => db.config.upsertServer("Local", { apiKey: "x".repeat(12) }), /reserved/);
});

const fs = require("node:fs");
const { tempDir } = require("./helpers.cjs");
const { scopedClient } = require("../dist/cjs/core/namespace.js");
const { validateServerAddress } = require("../dist/cjs/core/config-store.js");

test("server addresses are IPs or plain IDs, so one tenant cannot name a prefix of another", async (t) => {
  const { db } = await openDb(t);
  db.config.upsertServer("ten", { apiKey: "ten-key-123456" });
  await scopedClient(db, "ten").set("b:secret", "ten-only");
  assert.throws(() => db.config.upsertServer("ten:b", { apiKey: "tenb-key-123456" }), TypeError);
  assert.throws(() => validateServerAddress('x"><img>'), TypeError);
  assert.throws(() => validateServerAddress(""), TypeError);
  assert.throws(() => validateServerAddress("a".repeat(129)), TypeError);
  for (const address of ["::1", "fe80::1%eth0", "10.0.0.7", "app-server.eu_1"]) {
    assert.equal(validateServerAddress(address), address);
  }
});

test("IPv6 tenants are stored under an encoded prefix and keep their data across reopen", async (t) => {
  const storagePath = tempDir("ssdiskdb-ipv6-");
  let db = await connect({ storagePath });
  t.after(async () => {
    await db.close().catch(() => {});
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  db.config.upsertServer("::1", { apiKey: "v6-key-1234567" });
  await scopedClient(db, "::1").set("k", "v");
  await scopedClient(db, "::1").hset("h", "f", "x");
  assert.equal(await db.get("client:%3A%3A1:k"), "v");
  assert.equal(await db.get("client:::1:k"), undefined);
  await db.close();

  db = await connect({ storagePath });
  assert.equal(await scopedClient(db, "::1").get("k"), "v");
  assert.equal(await scopedClient(db, "::1").hget("h", "f"), "x");
  const page = await db.getAllKeysPage({ namespace: "::1", limit: 10 });
  assert.equal(page.entries.length, 2);
});

test("legacy un-encoded namespace keys are renamed once on open, longest address first", async (t) => {
  const storagePath = tempDir("ssdiskdb-legacy-ns-");
  let db = await connect({ storagePath });
  t.after(async () => {
    await db.close().catch(() => {});
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  for (const address of ["::1", "fe80::1", "fe80::1:2"]) db.config.upsertServer(address, { apiKey: `key-${address}-123456` });
  // What 0.3.x wrote for these tenants: the raw server ID inside the prefix.
  await db.set("client:::1:k", "v6", { ttl: 3_600_000 });
  await db.set("template", "longer");
  // A 0.3 hash field: raw server ID in the prefix and the unescaped hash name.
  await db.db.put("h:client:fe80::1:2:h:f", await db.db.get("s:template", { valueEncoding: "buffer" }), { valueEncoding: "buffer" });
  await db.set("client:fe80::1:k", "shorter");
  db.config.setMeta("namespace_prefix_v2", "");
  db.config.setMeta("field_keys_v2", "");
  await db.db.del("config:format:field_keys_v2"); // a 0.3 folder has neither marker
  await db.close();

  db = await connect({ storagePath });
  assert.equal(await scopedClient(db, "::1").get("k"), "v6");
  assert.ok(await scopedClient(db, "::1").pttl("k") > 0, "the TTL index follows the renamed key");
  assert.equal(await scopedClient(db, "fe80::1:2").hget("h", "f"), "longer");
  assert.equal(await scopedClient(db, "fe80::1").get("k"), "shorter");
  assert.equal(await db.get("client:::1:k"), undefined);
  for await (const key of db.db.keys({ gte: "ttl/", lt: "ttl0" })) assert.doesNotMatch(String(key), /client:::1:/);
});
