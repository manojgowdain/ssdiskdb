const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tempDir, openDb } = require("./helpers.cjs");

const KEY = "api:asha";
const THREE_PER_3S = { limit: 3, period: 3000 };

function freezeClock(t, now = 1_000_000) {
  t.mock.timers.enable({ apis: ["Date"], now });
}

async function storedEntry(db, key) {
  const page = await db.getAllKeysPage({ type: "ratelimit" });
  return page.entries.find((entry) => entry.key === `rl:${key}`);
}

test("allows the burst, then refuses with an exact retryAfter", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await db.rateLimit(KEY, THREE_PER_3S));

  assert.deepEqual(results.slice(0, 3), [
    { allowed: true, limit: 3, remaining: 2, retryAfter: 0, resetAfter: 1000 },
    { allowed: true, limit: 3, remaining: 1, retryAfter: 0, resetAfter: 2000 },
    { allowed: true, limit: 3, remaining: 0, retryAfter: 0, resetAfter: 3000 }
  ]);
  assert.deepEqual(results[3], { allowed: false, limit: 3, remaining: 0, retryAfter: 1000, resetAfter: 3000 });

  t.mock.timers.tick(1000);
  const later = await db.rateLimit(KEY, THREE_PER_3S);
  assert.equal(later.allowed, true);
  assert.equal(later.remaining, 0);
});

test("a refused call writes nothing", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  for (let i = 0; i < 3; i++) await db.rateLimit(KEY, THREE_PER_3S);
  const before = await storedEntry(db, KEY);

  const refused = await db.rateLimit(KEY, { limit: 3, period: 3000, burst: 2 });
  assert.equal(refused.allowed, false);
  assert.deepEqual(await storedEntry(db, KEY), before);
  assert.deepEqual(before.value, { tat: 1_000_000 + 3000, limit: 3, period: 3000, burst: 3 });
});

test("cost 0 peeks without writing", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  assert.deepEqual(await db.rateLimit(KEY, { ...THREE_PER_3S, cost: 0 }),
    { allowed: true, limit: 3, remaining: 3, retryAfter: 0, resetAfter: 0 });
  assert.equal(await db.exists(KEY), false);
  assert.equal(await storedEntry(db, KEY), undefined);
});

test("cost above burst can never succeed", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  const result = await db.rateLimit(KEY, { ...THREE_PER_3S, cost: 4 });
  assert.equal(result.allowed, false);
  assert.equal(result.retryAfter, -1);
  assert.equal(await storedEntry(db, KEY), undefined);
});

test("burst defaults to limit and can be raised", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  const options = { limit: 1, period: 1000, burst: 5 };
  for (let i = 0; i < 5; i++) assert.equal((await db.rateLimit(KEY, options)).allowed, true, `call ${i + 1}`);
  const sixth = await db.rateLimit(KEY, options);
  assert.equal(sixth.allowed, false);
  assert.equal(sixth.retryAfter, 1000);

  const first = await db.rateLimit("other", { limit: 2, period: 1000 });
  assert.equal(first.remaining, 1);
});

test("lowering burst clamps remaining at 0", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  for (let i = 0; i < 10; i++) await db.rateLimit(KEY, { limit: 10, period: 10_000 });
  const result = await db.rateLimit(KEY, { limit: 10, period: 10_000, burst: 2 });
  assert.equal(result.allowed, false);
  assert.equal(result.remaining, 0);
  assert.equal(result.retryAfter, 9000);
});

test("the record expires when the bucket is full again", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  await db.rateLimit(KEY, THREE_PER_3S);
  assert.deepEqual(await db.keys("*"), [KEY]);
  t.mock.timers.tick(1001);
  assert.deepEqual(await db.keys("*"), []);
  assert.equal((await db.rateLimit(KEY, THREE_PER_3S)).remaining, 2);
});

test("invalid options are a RangeError", async (t) => {
  const { db } = await openDb(t);
  for (const options of [
    { limit: 0, period: 1000 },
    { limit: 1, period: 1.5 },
    { limit: 1, period: 1000, burst: 0 },
    { limit: 1, period: 1000, cost: -1 },
    { limit: Infinity, period: 1000 },
    { period: 1000 }
  ]) {
    await assert.rejects(db.rateLimit(KEY, options), RangeError, JSON.stringify(options));
  }
  await assert.rejects(db.rateLimit(KEY), RangeError);
});

test("is its own key type", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  await db.rateLimit(KEY, THREE_PER_3S);
  assert.equal(await db.type(KEY), "ratelimit");
  assert.deepEqual((await db.scanKeys({ type: "ratelimit" })).keys, [KEY]);
  assert.equal((await db.getAllKeysPage({ type: "ratelimit" })).entries.length, 1);
  assert.equal(await db.del(KEY), 1);
  assert.equal((await db.rateLimit(KEY, THREE_PER_3S)).remaining, 2);
});

test("concurrent calls never exceed the limit", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  const results = await Promise.all(Array.from({ length: 50 }, () => db.rateLimit(KEY, { limit: 10, period: 60_000 })));
  assert.equal(results.filter((result) => result.allowed).length, 10);
});

test("survives export and import", async (t) => {
  freezeClock(t);
  const { db } = await openDb(t);
  await db.rateLimit(KEY, THREE_PER_3S);
  const file = path.join(tempDir(), "export.jsonl");
  await db.exportData(file);
  const { db: fresh } = await openDb(t);
  await fresh.importData(file);
  assert.equal(await fresh.type(KEY), "ratelimit");
  assert.equal((await fresh.rateLimit(KEY, THREE_PER_3S)).remaining, 1);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("read-only mode rejects it", async (t) => {
  const { db } = await openDb(t);
  await db.setReadOnly(true);
  await assert.rejects(db.rateLimit(KEY, THREE_PER_3S), { name: "ReadOnlyError" });
  await assert.rejects(db.rateLimit(KEY, { ...THREE_PER_3S, cost: 0 }), { name: "ReadOnlyError" });
});

// ---- Over every transport (no mocked clock: a server shares this process) ----

const crypto = require("node:crypto");
const net = require("node:net");
const { connect } = require("./helpers.cjs");
const SSDiskDB = require("../dist/cjs/core/index.js").default;

const PER_MINUTE = { limit: 3, period: 60_000 };

async function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

/** A local database serving gRPC and HTTP, with namespaces ns-a and ns-b. */
async function servers(t) {
  const { db } = await openDb(t);
  const apiKey = `rl-${crypto.randomBytes(6).toString("hex")}`;
  await db.config.upsertServer("ns-a", { apiKey, status: "allowed" });
  await db.config.upsertServer("ns-b", { apiKey: `${apiKey}-b`, status: "allowed" });
  const grpcAddress = await db.startGrpcServer({ host: "127.0.0.1", port: 0 });
  const port = await freePort();
  await db.startDashboard(port, undefined, "127.0.0.1");
  return { db, apiKey, grpcAddress, port };
}

async function fourCalls(client) {
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await client.rateLimit(KEY, PER_MINUTE));
  return results.map((result) => result.allowed);
}

test("works over gRPC, HTTP and the SSDiskDB class", async (t) => {
  const { apiKey, grpcAddress, port } = await servers(t);
  const overGrpc = await connect(`ssdiskdb+grpc://${apiKey}@${grpcAddress}/ns-a`);
  t.after(() => overGrpc.close());
  assert.deepEqual(await fourCalls(overGrpc), [true, true, true, false]);

  const overHttp = await connect(`ssdiskdb://${apiKey}-b@127.0.0.1:${port}/ns-b`);
  t.after(() => overHttp.close());
  assert.deepEqual(await fourCalls(overHttp), [true, true, true, false]);

  const dir = tempDir();
  const native = new SSDiskDB(dir);
  t.after(async () => { await native.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  assert.deepEqual(await fourCalls(native), [true, true, true, false]);
});

test("namespaces are separate", async (t) => {
  const { db, apiKey, grpcAddress } = await servers(t);
  const a = await connect(`ssdiskdb+grpc://${apiKey}@${grpcAddress}/ns-a`);
  const b = await connect(`ssdiskdb+grpc://${apiKey}-b@${grpcAddress}/ns-b`);
  t.after(async () => { await a.close(); await b.close(); });
  assert.equal((await a.rateLimit(KEY, PER_MINUTE)).remaining, 2);
  assert.equal((await b.rateLimit(KEY, PER_MINUTE)).remaining, 2);
  const stored = (await db.getAllKeysPage({ type: "ratelimit" })).entries.map((entry) => entry.key).sort();
  assert.equal(stored.length, 2);
  assert.ok(stored.every((key) => key.startsWith("rl:client:")), stored.join(", "));
});

test("concurrent gRPC calls never exceed the limit", async (t) => {
  const { apiKey, grpcAddress } = await servers(t);
  const client = await connect(`ssdiskdb+grpc://${apiKey}@${grpcAddress}/ns-a`);
  t.after(() => client.close());
  const results = await Promise.all(Array.from({ length: 50 }, () => client.rateLimit(KEY, { limit: 10, period: 60_000 })));
  assert.equal(results.filter((result) => result.allowed).length, 10);
});

test("POST /v1/rateLimit answers the result, and bad options are a 400", async (t) => {
  const { apiKey, port } = await servers(t);
  const post = (body) => fetch(`http://127.0.0.1:${port}/v1/rateLimit`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`ns-a:${apiKey}`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const ok = await post([KEY, { limit: 3, period: 3000 }]);
  assert.equal(ok.status, 200);
  const { result } = await ok.json();
  assert.equal(result.allowed, true);
  assert.equal(result.remaining, 2);
  assert.equal((await post([KEY, { limit: 0, period: 3000 }])).status, 400);
});
