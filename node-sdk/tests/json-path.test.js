const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { openDb } = require("./helpers.cjs");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const prototypePaths = ["$.__proto__.polluted", "$.a.constructor.prototype.polluted", "$.prototype", "$..x", "$.a.", "constructor"];

test("JSON paths cannot reach the prototype chain", async (t) => {
  const { db } = await openDb(t);
  await db.jsonset("doc", { a: {} });
  for (const path of prototypePaths) {
    await assert.rejects(db.jsonset("doc", "yes", path), TypeError, `jsonset ${path}`);
    await assert.rejects(db.jsonget("doc", path), TypeError, `jsonget ${path}`);
    await assert.rejects(db.jsondel("doc", path), TypeError, `jsondel ${path}`);
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  // Inherited members are not part of the document.
  assert.equal(await db.jsonget("doc", "$.a.toString"), undefined);
  assert.equal(await db.jsonget("doc", "$.a.hasOwnProperty"), undefined);
  assert.equal(await db.jsondel("doc", "$.a.toString"), 0);
});

test("JSON writes create plain objects and refuse to descend into non-objects", async (t) => {
  const { db } = await openDb(t);
  await db.jsonset("doc", 1, "$.a.b.c");
  assert.deepEqual(await db.jsonget("doc"), { a: { b: { c: 1 } } });
  await db.jsonset("doc", "x", "a.d");
  assert.equal(await db.jsonget("doc", "$.a.d"), "x");
  await db.jsonset("list", { items: [10, 20] });
  assert.equal(await db.jsonget("list", "$.items.1"), 20);

  await db.jsonset("scalar", 5);
  await assert.rejects(db.jsonset("scalar", 1, "$.a"), TypeError);
  await db.jsonset("text", { a: "text" });
  await assert.rejects(db.jsonset("text", 1, "$.a.b"), TypeError);
  assert.deepEqual(await db.jsonget("text"), { a: "text" });
});

test("deleting a whole JSON document is seen through the cache", async (t) => {
  const { db } = await openDb(t, { cache: { maxEntries: 100 } });
  await db.jsonset("cached", { x: 1 });
  assert.deepEqual(await db.jsonget("cached"), { x: 1 });
  assert.equal(await db.jsondel("cached"), 1);
  assert.equal(await db.jsonget("cached"), undefined);
  assert.equal(await db.jsondel("cached"), 0);
});

test("a prototype JSON path over the HTTP RPC is a 400", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("json-app", { apiKey: "json-app-key-1" });
  const response = await fetch(`http://127.0.0.1:${port}/api/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": "json-app-key-1", "X-Server-Id": "json-app" },
    body: JSON.stringify({ action: "jsonset", args: ["doc", "yes", "$.__proto__.polluted"] })
  });
  assert.equal(response.status, 400);
  assert.equal(({}).polluted, undefined);
});
