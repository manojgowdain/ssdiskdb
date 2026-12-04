const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { connect, openDb, tempDir } = require("./helpers.cjs");
const { scopedClient } = require("../dist/cjs/core/namespace.js");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function resp(address, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(address.slice(address.lastIndexOf(":") + 1)), "127.0.0.1");
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.endsWith("\r\n")) {
        socket.end();
        resolve(data);
      }
    });
    socket.on("error", reject);
    socket.write(payload);
  });
}

// --- Task 15: hash and sorted-set names cannot run into their fields -------

test("hash and sorted-set names containing ':' do not collide with fields", async (t) => {
  const { db } = await openDb(t);
  await db.hset("a:b", "c", "first");
  await db.hset("a", "b:c", "second");
  assert.equal(await db.hget("a:b", "c"), "first");
  assert.equal(await db.hget("a", "b:c"), "second");
  assert.deepEqual(await db.hgetall("a"), { "b:c": "second" });
  assert.deepEqual(await db.hgetall("a:b"), { c: "first" });

  await db.hset("profile:1001", "email", "ada@example.com");
  assert.deepEqual(await db.hgetall("profile"), {});
  assert.equal(await db.hlen("profile"), 0);

  await db.zset("r:x", "m", 1);
  await db.zset("r", "x:m", 2);
  assert.equal(await db.zscore("r:x", "m"), 1);
  assert.deepEqual(await db.zrange("r", 0, -1), ["x:m"]);
  assert.equal(await db.zcard("r"), 1);

  await db.hset("100%:x", "f", "percent");
  assert.equal(await db.hget("100%:x", "f"), "percent");
  assert.deepEqual(await db.hgetall("100%"), {});
});

test("0.3 hash and sorted-set keys are rewritten once on open, with a report", async (t) => {
  const storagePath = tempDir("ssdiskdb-field-keys-");
  let db = await connect({ storagePath });
  t.after(async () => {
    await db.close().catch(() => {});
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  // Raw records exactly as 0.3 wrote them: `h:<name>:<field>`, split at the last ':'.
  await db.set("template", "Ada");
  await db.set("template-ttl", "token", { ttl: 3_600_000 });
  const raw = await db.db.get("s:template", { valueEncoding: "buffer" });
  const rawWithTtl = await db.db.get("s:template-ttl", { valueEncoding: "buffer" });
  let ttlIndex;
  for await (const key of db.db.keys({ gte: "ttl/", lt: "ttl0" })) if (String(key).endsWith("/s:template-ttl")) ttlIndex = String(key);
  await db.db.put("h:user:1:name", raw, { valueEncoding: "buffer" });
  await db.db.put("h:plain:field", raw, { valueEncoding: "buffer" });
  await db.db.put("h:sess:9:tok", rawWithTtl, { valueEncoding: "buffer" });
  await db.db.put(ttlIndex.replace("/s:template-ttl", "/h:sess:9:tok"), "", { valueEncoding: "utf8" });
  await db.zset("template-z", "m", 7);
  const rawScore = await db.db.get("z:template-z:m", { valueEncoding: "buffer" });
  await db.db.put("z:board:eu:alice", rawScore, { valueEncoding: "buffer" });
  await db.zrem("template-z", "m");
  db.config.setMeta("field_keys_v2", "");
  await db.db.del("config:format:field_keys_v2"); // a 0.3 folder has neither marker
  await db.close();

  db = await connect({ storagePath });
  assert.equal(await db.hget("user:1", "name"), "Ada");
  assert.equal(await db.hget("plain", "field"), "Ada");
  assert.equal(await db.hget("sess:9", "tok"), "token");
  assert.ok(await db.pttl("template-ttl") > 0);
  assert.equal(await db.zscore("board:eu", "alice"), 7);
  const remaining = [];
  for await (const key of db.db.keys()) remaining.push(String(key));
  assert.ok(!remaining.includes("h:user:1:name"));
  assert.ok(!remaining.some((key) => key.endsWith("/h:sess:9:tok")), "the TTL index follows the renamed field");

  const report = JSON.parse(fs.readFileSync(path.join(storagePath, "ssdiskdb-migration-field-keys.json"), "utf8"));
  const listed = report.keys.map((entry) => entry.from);
  assert.ok(listed.includes("h:user:1:name"));
  assert.ok(listed.includes("z:board:eu:alice"));
  assert.ok(!listed.includes("h:plain:field"), "names without ':' were never ambiguous");
});

test("the field-key migration never re-runs on 0.4 data, even without the config file", async (t) => {
  const storagePath = tempDir("ssdiskdb-field-keys-rerun-");
  let db = await connect({ storagePath });
  t.after(async () => {
    await db.close().catch(() => {});
    fs.rmSync(storagePath, { recursive: true, force: true });
  });
  await db.hset("a:b", "c", "first");
  await db.hset("a", "b:c", "second");
  await db.zset("100%", "m:n", 3);
  await db.close();
  // Lost or deleted config (accounts reset, a LevelDB-only backup restore): the
  // SQLite marker is gone, but the data is already in the 0.4 encoding.
  fs.rmSync(path.join(storagePath, "ssdiskdb-config.sqlite"), { force: true });

  db = await connect({ storagePath });
  assert.equal(await db.hget("a:b", "c"), "first");
  assert.equal(await db.hget("a", "b:c"), "second");
  assert.equal(await db.zscore("100%", "m:n"), 3);
  assert.ok(!fs.existsSync(path.join(storagePath, "ssdiskdb-migration-field-keys.json")));
});

// --- Task 8: keys, dbsize, randomkey and type see every kind ----------------

test("keys, dbsize, randomkey and type cover every data kind", async (t) => {
  const { db } = await openDb(t);
  await db.set("k-string", "v");
  await db.hset("k-hash", "a", 1);
  await db.hset("k-hash", "b", 2);
  await db.lpush("k-list", ["x"]);
  await db.jsonset("k-json", { a: 1 });
  await db.xadd("k-stream", { a: 1 });
  await db.geoadd("k-geo", [{ longitude: 13.4, latitude: 52.5, member: "berlin" }]);
  await db.pfadd("k-pf", ["x"]);
  await db.sadd("k-set", ["x"]);
  await db.zset("k-zset", "m", 1);
  await scopedClient(db, "tenant").set("hidden", "tenant-only");

  const names = ["k-string", "k-hash", "k-list", "k-json", "k-stream", "k-geo", "k-pf", "k-set", "k-zset"];
  assert.deepEqual((await db.keys("*")).sort(), [...names].sort());
  assert.equal(await db.dbsize(), names.length);
  assert.ok(names.includes(await db.randomkey()));
  assert.deepEqual(
    await Promise.all(names.map((name) => db.type(name))),
    ["string", "hash", "list", "json", "stream", "geo", "pf", "set", "zset"]
  );
  assert.equal(await db.type("missing"), "none");
  assert.deepEqual(await db.keys("nope*"), []);
  assert.deepEqual((await db.keys("k-?s*")).sort(), ["k-json", "k-zset"]);
  assert.deepEqual((await db.keys("k-s*")).sort(), ["k-set", "k-stream", "k-string"]);

  const tenant = scopedClient(db, "tenant");
  assert.deepEqual(await tenant.keys("*"), ["hidden"]);
  assert.equal(await tenant.dbsize(), 1);
  assert.equal(await tenant.type("hidden"), "string");
});

test("a remote client lists the keys of its own namespace", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("kp-app", { apiKey: "kp-app-key-123" });
  const remote = await connect({ remoteUrl: `http://127.0.0.1:${port}`, apiKey: "kp-app-key-123", serverId: "kp-app" });
  t.after(() => remote.close());
  await remote.set("kp:a", 1);
  await remote.set("kp:b", 2);
  await remote.hset("kp:h", "f", 1);
  await db.set("kp:root", "not theirs");
  assert.deepEqual((await remote.keys("kp:*")).sort(), ["kp:a", "kp:b", "kp:h"]);
  assert.equal(await remote.dbsize(), 3);
});

// --- Task 10 and del of every kind -----------------------------------------

test("del and unlink remove a key of any kind and count only what existed", async (t) => {
  const { db } = await openDb(t);
  assert.equal(await db.del("missing"), 0);
  assert.equal(await db.unlink("missing"), 0);
  await db.set("s", 1);
  await db.lpush("l", ["x"]);
  await db.hset("h", "a", 1);
  await db.hset("h", "b", 2);
  await db.jsonset("j", { a: 1 });
  await db.set("expiring", 1, { ttl: 60_000 });
  for (const key of ["s", "l", "h", "j", "expiring"]) {
    assert.equal(await db.del(key), 1, key);
    assert.equal(await db.type(key), "none", key);
  }
  assert.equal(await db.del("l"), 0);
  for await (const key of db.db.keys({ gte: "ttl/", lt: "ttl0" })) assert.doesNotMatch(String(key), /\/s:expiring$/);

  await db.set("present", 1);
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0 });
  assert.equal(await resp(address, "*3\r\n$3\r\nDEL\r\n$7\r\npresent\r\n$7\r\nmissing\r\n"), ":1\r\n");
});

// --- Task 19: the dashboard deletes keys of every type --------------------

test("the dashboard deletes keys of every type; juniors cannot", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
  db.config.setAdmin("owner", sha256("owner-password"));
  db.config.upsertSubaccount("reader", sha256("reader-password"), "junior");
  const login = async (username, password) => {
    const response = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    return response.headers.get("set-cookie").split(";")[0];
  };
  const remove = (cookie, key) => fetch(`${base}/api/keys`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ key })
  });
  await db.lpush("queue", ["a"]);
  await db.set("queue", "a string of the same name");
  await db.jsonset("doc", { a: 1 });
  await db.hset("prof:1", "role", "admin");
  await db.hset("prof:1", "team", "core");
  const rawKeys = (await db.getAllKeysPage({ limit: 50 })).entries.map((entry) => entry.key);

  const reader = await login("reader", "reader-password");
  assert.equal((await remove(reader, "l:queue")).status, 403);

  const owner = await login("owner", "owner-password");
  assert.equal((await remove(owner, "l:queue")).status, 200);
  assert.equal((await remove(owner, "json:doc")).status, 200);
  const roleField = rawKeys.find((key) => key.startsWith("h:") && key.endsWith(":role"));
  assert.equal((await remove(owner, roleField)).status, 200);
  assert.equal(await db.type("queue"), "string", "a row deletes only its own type");
  assert.equal(await db.get("queue"), "a string of the same name");
  assert.equal(await db.type("doc"), "none");
  assert.deepEqual(await db.hgetall("prof:1"), { team: "core" }, "a hash row deletes that field only");
  assert.equal((await remove(owner, "nonsense")).status, 400);
});

test("hdel and zdel count only fields and members that existed", async (t) => {
  const { db } = await openDb(t);
  assert.equal(await db.hdel("h", "missing"), 0);
  await db.hset("h", "f", 1, { ttl: 60_000 });
  assert.equal(await db.hdel("h", "f"), 1);
  for await (const key of db.db.keys({ gte: "ttl/", lt: "ttl0" })) assert.doesNotMatch(String(key), /\/h:h:f$/, "the field's TTL index entry goes too");
  assert.equal(await db.zdel("z", "missing"), 0);
  await db.zset("z", "m", 1);
  assert.equal(await db.zdel("z", "m"), 1);
  assert.equal(await db.zcard("z"), 0);
});

test("getAllKeysPage search matches hash and sorted-set names containing ':'", async (t) => {
  const { db } = await openDb(t);
  await db.hset("app:user", "name", "Ada");
  await db.zset("app:scores", "ada", 1);
  await db.set("app:flag", 1);
  await db.set("other", 1);
  const search = async (text) => (await db.getAllKeysPage({ search: text, limit: 50 })).entries.map((entry) => entry.key).sort();
  assert.deepEqual(await search("app:"), ["h:app%3Auser:name", "s:app:flag", "z:app%3Ascores:ada"]);
  assert.deepEqual(await search("APP:USER"), ["h:app%3Auser:name"], "the search ignores case");
  assert.deepEqual(await search("user:name"), ["h:app%3Auser:name"], "it matches the name and field together");
  assert.deepEqual(await search("app%3auser"), ["h:app%3Auser:name"], "the stored form still matches");
});
