const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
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

/** Starts a dashboard with an admin account and returns a signed-in GET helper. */
async function dashboard(t) {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  db.config.setAdmin("owner", crypto.createHash("sha256").update("owner-password").digest("hex"));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-password" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const get = (path) => fetch(`${base}${path}`, { headers: { Cookie: cookie } });
  return { db, get };
}

test("the dashboard key list pages by number and reports the total", async (t) => {
  const { db, get } = await dashboard(t);
  for (let i = 0; i < 7; i++) await db.set(`paged:${i}`, i);
  await db.hset("paged:h", "f", 1);
  await db.set("other", 1);
  const page = async (params) => {
    const response = await get(`/api/keys?${new URLSearchParams({ search: "paged:", limit: "3", ...params })}`);
    assert.equal(response.status, 200);
    return response.json();
  };

  const first = await page({ page: "1" });
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 3);
  assert.equal(first.total, 8, "7 strings and 1 hash field match");
  assert.equal(first.exact, true);
  assert.equal(first.entries.length, 3);

  const seen = new Set();
  for (const number of ["1", "2", "3"]) {
    for (const entry of (await page({ page: number })).entries) seen.add(entry.rawKey);
  }
  assert.equal(seen.size, 8, "pages 1-3 hold every match once");
  assert.equal((await page({ page: "3" })).entries.length, 2);
  assert.deepEqual((await page({ page: "9" })).entries, [], "a page past the end is empty");

  for (const bad of ["0", "-1", "1.5", "x"]) {
    assert.equal((await get(`/api/keys?limit=3&page=${bad}`)).status, 400, `page=${bad}`);
  }
});

test("the dashboard key total stops counting at 10,000 and says so", async (t) => {
  const { db, get } = await dashboard(t);
  await db.mset(Array.from({ length: 10_050 }, (_, i) => [`bulk:${String(i).padStart(5, "0")}`, i]));
  const reply = await (await get("/api/keys?limit=50&page=2")).json();
  assert.equal(reply.entries.length, 50);
  assert.equal(reply.exact, false, "more keys exist than were counted");
  assert.ok(reply.total >= 10_000, String(reply.total));
});

test("the dashboard overview counts distinct keys by type and namespace", async (t) => {
  const { db, get } = await dashboard(t);
  await db.set("a", 1);
  await db.set("b", 2);
  await db.hset("h", "f1", 1);
  await db.hset("h", "f2", 2);
  await db.zset("z", "m1", 1);
  await db.zset("z", "m2", 2);
  await db.lpush("l", ["x"]);
  await db.sadd("st", ["x"]);
  await db.jsonset("j", { a: 1 });
  await db.set("client:app:x", 1);
  await db.hset("client:app:h", "f", 1);

  const response = await get("/api/overview");
  assert.equal(response.status, 200);
  const overview = await response.json();
  assert.equal(overview.total, 9, "a hash or sorted set counts once, however many fields it has");
  assert.equal(overview.exact, true);
  assert.deepEqual(overview.types, { string: 3, hash: 2, zset: 1, list: 1, set: 1, json: 1 });
  assert.deepEqual(overview.namespaces, { Local: 7, app: 2 });
});
