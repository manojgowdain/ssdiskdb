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
