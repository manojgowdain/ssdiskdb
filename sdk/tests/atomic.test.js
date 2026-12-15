const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { connect, openDb } = require("./helpers.cjs");

test("atomic applies every operation when all checks hold, in order", async (t) => {
  const { db } = await openDb(t);
  await db.set("stock", 5);
  const result = await db.atomic({
    checks: [{ key: "stock", equals: 5 }, { key: "order:1", exists: false }],
    operations: [
      { type: "incr", key: "stock", by: -1 },
      { type: "set", key: "order:1", value: { item: "book" }, ttl: 60_000 },
      { type: "hset", key: "user:1", field: "lastOrder", value: "order:1" },
      { type: "hincrby", key: "user:1", field: "orders", by: 1 },
      { type: "set", key: "tmp", value: 1 },
      { type: "incr", key: "tmp", by: 2 },
      { type: "delete", key: "missing" }
    ]
  });
  assert.deepEqual(result, { ok: true, results: [4, 1, 1, 1, 1, 3, 0] });
  assert.equal(await db.get("stock"), 4);
  assert.deepEqual(await db.get("order:1"), { item: "book" });
  assert.ok((await db.pttl("order:1")) > 0);
  assert.deepEqual(await db.hgetall("user:1"), { lastOrder: "order:1", orders: 1 });
  assert.equal(await db.get("tmp"), 3);
});

test("a failed check writes nothing and names the check", async (t) => {
  const { db } = await openDb(t);
  await db.set("stock", 0);
  const result = await db.atomic({
    checks: [{ key: "stock", exists: true }, { key: "stock", equals: 1 }],
    operations: [{ type: "set", key: "order", value: 1 }, { type: "incr", key: "stock", by: -1 }]
  });
  assert.deepEqual(result, { ok: false, failedCheck: 1, results: [] });
  assert.equal(await db.get("order"), undefined);
  assert.equal(await db.get("stock"), 0);
});

test("an error in a later operation rolls back the earlier ones", async (t) => {
  const { db } = await openDb(t);
  await db.set("text", "not a number");
  await db.set("a", "before");
  await assert.rejects(db.atomic({ operations: [{ type: "set", key: "a", value: "after" }, { type: "incr", key: "text" }] }), /not an integer/);
  assert.equal(await db.get("a"), "before");
  await assert.rejects(db.atomic({ operations: [{ type: "bogus", key: "a" }] }), /unknown type/);
  await assert.rejects(db.atomic({ checks: [{ key: "a" }], operations: [] }), /exactly one of exists or equals/);
  await assert.rejects(db.atomic({ operations: [{ type: "set", key: "a", value: 1, ttl: -1 }] }), /TTL/);
});

test("deleting a key with a TTL also clears its expiry row; keepTtl keeps it", async (t) => {
  const { db } = await openDb(t);
  await db.set("k", 1, { ttl: 60_000 });
  await db.atomic({ operations: [{ type: "set", key: "k", value: 2, keepTtl: true }] });
  assert.ok((await db.pttl("k")) > 0);
  await db.atomic({ operations: [{ type: "delete", key: "k" }] });
  assert.equal(await db.exists("k"), false);
  const report = await db.checkIntegrity();
  assert.equal(report.ok, true);
  assert.equal(report.staleTtlRows, 0);
});

test("cas succeeds for exactly one of many concurrent writers", async (t) => {
  const { db } = await openDb(t);
  await db.set("version", 1);
  const outcomes = await Promise.all(Array.from({ length: 50 }, (_, i) => db.cas("version", 1, 100 + i)));
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.equal(await db.cas("absent", undefined, "created"), true);
  assert.equal(await db.cas("absent", undefined, "again"), false);
  assert.deepEqual(await db.cas("obj", undefined, { a: [1, 2] }), true);
  assert.equal(await db.cas("obj", { a: [1, 2] }, { a: [3] }), true);
  assert.deepEqual(await db.get("obj"), { a: [3] });
});

test("optimistic counter with cas loses no update under concurrency", async (t) => {
  const { db } = await openDb(t);
  await db.set("counter", 0);
  const increment = async () => {
    for (;;) {
      const current = await db.get("counter");
      if (await db.cas("counter", current, current + 1)) return;
    }
  };
  await Promise.all(Array.from({ length: 40 }, increment));
  assert.equal(await db.get("counter"), 40);
});

test("atomic over HTTP stays inside the caller's namespace", async (t) => {
  const port = await new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("edge", { apiKey: "edge-key-123456" });
  const remote = await connect(`ssdiskdb://edge-key-123456@127.0.0.1:${port}/edge`);
  t.after(() => remote.close());
  await db.set("shared", "local");
  const result = await remote.atomic({ checks: [{ key: "shared", exists: false }], operations: [{ type: "set", key: "shared", value: "remote" }] });
  assert.equal(result.ok, true);
  assert.equal(await db.get("shared"), "local");
  assert.equal(await remote.get("shared"), "remote");
  assert.equal(await remote.cas("shared", "remote", "v2"), true);
  assert.equal(await remote.get("shared"), "v2");
});
