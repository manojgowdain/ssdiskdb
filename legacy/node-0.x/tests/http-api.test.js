// The /v1 HTTP data API and the dashboard's storage, expiry, maintenance and backup routes.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { openDb, connect } = require("./helpers.cjs");
const { DATA_OPERATIONS } = require("../dist/cjs/core/operation-catalog.js");
const { OPERATION_DOCS } = require("../dist/cjs/core/operation-docs.js");

const KEY = "web-1-test-key";

async function server(t) {
  const { db } = await openDb(t);
  const net = require("node:net");
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
  await db.startDashboard(port, undefined, "127.0.0.1");
  db.config.upsertServer("web-1", { apiKey: KEY });
  const base = `http://127.0.0.1:${port}`;
  const basic = { Authorization: `Basic ${Buffer.from(`web-1:${KEY}`).toString("base64")}` };
  const call = async (method, path, body, headers = basic) => {
    const response = await fetch(`${base}${path}`, { method, headers, body });
    return { status: response.status, response, body: response.headers.get("content-type")?.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
  const post = (operation, ...args) => call("POST", `/v1/${operation}`, JSON.stringify(args)).then((reply) => reply.body.result);
  const signIn = async (role) => {
    const hash = crypto.createHash("sha256").update(`${role}-password`).digest("hex");
    if (role === "owner") db.config.setAdmin("owner", hash);
    else db.config.upsertSubaccount(role, hash, role);
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: role, password: `${role}-password` }) });
    assert.equal(login.status, 200, await login.text());
    const headers = { Cookie: login.headers.get("set-cookie").split(";")[0], "Content-Type": "application/json" };
    return (method, path, body) => call(method, path, body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body), headers);
  };
  return { db, base, port, basic, call, post, signIn };
}

test("every operation is described, and only those", () => {
  assert.deepEqual(Object.keys(OPERATION_DOCS).sort(), DATA_OPERATIONS.map((operation) => operation.name).sort());
  for (const { name, exampleArgs } of DATA_OPERATIONS) {
    const params = OPERATION_DOCS[name].params ? OPERATION_DOCS[name].params.split(", ") : [];
    const required = params.filter((param) => !param.endsWith("?")).length;
    assert.ok(exampleArgs.length >= required && exampleArgs.length <= params.length, `${name}(${OPERATION_DOCS[name].params}) against its example`);
  }
});

test("POST /v1/<operation> runs inside the caller's namespace", async (t) => {
  const { db, post, call } = await server(t);
  assert.equal(await post("set", "user:1", { name: "Manoj" }), 1);
  assert.deepEqual(await post("get", "user:1"), { name: "Manoj" });
  assert.deepEqual(await db.get("client:web-1:user:1"), { name: "Manoj" });
  await db.set("secret", "main keyspace");
  assert.equal(await post("get", "secret"), null);
  assert.deepEqual(await post("mget", ["user:1", "none"]), [{ name: "Manoj" }, null]);
  assert.deepEqual(await post("set", "bytes", { $ssdb: "buffer", base64: "AP8=" }), 1);
  assert.deepEqual(await post("get", "bytes"), { $ssdb: "buffer", base64: "AP8=" });
  for (const [path, body, status] of [["/v1/nothing", "[]", 404], ["/v1/get", "{", 400], ["/v1/get", "{}", 400], ["/v1/incrby", '["n","x"]', 400], ["/v1/backup", '["x"]', 404]]) {
    const reply = await call("POST", path, body);
    assert.equal(reply.status, status, `${path} ${body}`);
    assert.equal(typeof reply.body.error, "string");
  }
});

test("GET works for operations that only read, with typed path arguments and options", async (t) => {
  const { call, post } = await server(t);
  await post("rpush", "queue", ["a", "b", "c"]);
  await post("zset", "board", "a", 1);
  for (let i = 0; i < 5; i++) await post("set", `user:${i}`, i);
  const get = async (path) => (await call("GET", path)).body.result;
  assert.deepEqual(await get("/v1/lrange/queue/0/-1"), ["a", "b", "c"]);
  assert.equal(await get("/v1/get/user%3A3"), 3);
  assert.deepEqual((await get("/v1/scanKeys?match=user:*&count=100")).keys.length, 5);
  assert.deepEqual(await get(`/v1/mget?args=${encodeURIComponent('[["user:1","user:2"]]')}`), [1, 2]);
  assert.deepEqual(await get("/v1/zrevrange/board/0/-1?withScores=true"), [{ member: "a", score: 1 }]);
  assert.equal((await call("GET", "/v1/del/user%3A3")).status, 405, "a GET never changes data");
});

test("text that is not ASCII survives requests of any size", async (t) => {
  const { db, port, post } = await server(t);
  const native = await connect(`ssdiskdb://${KEY}@127.0.0.1:${port}/web-1`);
  t.after(() => native.close());
  const value = "₹ಮನೋಜ🙂".repeat(60_000);
  await native.set("native", value);
  await post("set", "v1", value);
  assert.ok(await db.get("client:web-1:native") === value, "/api/rpc");
  assert.ok(await db.get("client:web-1:v1") === value, "/v1");
});

test("/v1/kv reads any type and writes the plain body", async (t) => {
  const { call, post, basic } = await server(t);
  const put = (path, body, type) => call("PUT", path, body, { ...basic, ...(type ? { "Content-Type": type } : {}) });
  assert.deepEqual((await put("/v1/kv/a/b?ttl=60000", '{"x":1}', "application/json")).body, { ok: true });
  const read = (await call("GET", "/v1/kv/a%2Fb")).body;
  assert.deepEqual([read.key, read.type, read.value], ["a/b", "string", { x: 1 }]);
  assert.ok(read.ttl > 50_000 && read.ttl <= 60_000);
  await put("/v1/kv/text", "hello", "text/plain");
  assert.equal(await post("get", "text"), "hello");
  await put("/v1/kv/image", Buffer.from([0, 255]), "image/png");
  const image = await call("GET", "/v1/kv/image");
  assert.equal(image.response.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(image.body, Buffer.from([0, 255]));
  await post("hset", "profile", "role", "admin");
  assert.deepEqual((await call("GET", "/v1/kv/profile")).body.value, { role: "admin" });
  assert.deepEqual((await call("DELETE", "/v1/kv/profile")).body, { deleted: true });
  assert.equal((await call("GET", "/v1/kv/profile")).status, 404);
  assert.equal((await put("/v1/kv/text?ttl=soon", "x", "text/plain")).status, 400);
});

test("sign-in: every header style, refusals, and no cross-site or session access", async (t) => {
  const { db, call, signIn } = await server(t);
  const status = async (headers) => (await call("GET", "/v1/dbsize", undefined, headers)).status;
  assert.equal(await status({ Authorization: `Bearer ${KEY}`, "X-Server-Id": "web-1" }), 200);
  assert.equal(await status({ "X-API-Key": KEY, "X-Server-Id": "web-1" }), 200);
  assert.equal(await status({}), 401);
  assert.equal(await status({ Authorization: "Bearer wrong-key-value", "X-Server-Id": "web-1" }), 403);
  assert.equal(await status({ Authorization: `Bearer ${KEY}`, "X-Server-Id": "web-2" }), 403);
  const admin = await signIn("owner");
  assert.equal((await admin("GET", "/v1/dbsize")).status, 401, "a dashboard session is not an API key");
  assert.equal((await call("POST", "/v1/dbsize", "[]", { "X-API-Key": KEY, "X-Server-Id": "web-1", Origin: "https://elsewhere.example" })).status, 403);
  db.config.toggleServerBlocked("web-1");
  assert.equal(await status({ "X-API-Key": KEY, "X-Server-Id": "web-1" }), 403);
});

test("the index and OpenAPI description list every operation", async (t) => {
  const { call } = await server(t);
  const index = (await call("GET", "/v1", undefined, {})).body;
  assert.equal(index.operations.length, DATA_OPERATIONS.length);
  const api = (await call("GET", "/v1/openapi.json", undefined, {})).body;
  assert.equal(api.openapi, "3.1.0");
  for (const { name } of DATA_OPERATIONS) assert.ok(api.paths[`/v1/${name}`].post.summary, name);
});

test("the served OpenAPI document equals the checked-in contract in api-spec/openapi.json", async (t) => {
  const fs = require("node:fs");
  const path = require("node:path");
  const file = path.join(__dirname, "..", "..", "..", "api-spec", "openapi.json");
  if (!fs.existsSync(file)) return t.skip("api-spec/ is not part of this checkout");
  const { call } = await server(t);
  const served = (await call("GET", "/v1/openapi.json", undefined, {})).body;
  assert.deepEqual(served, JSON.parse(fs.readFileSync(file, "utf8")),
    "the contract changed: run `npm run build && node scripts/export-openapi.cjs` and review the diff");
});

test("expiry from the dashboard: on a new key, changed, and removed, for the whole key", async (t) => {
  const { db, signIn } = await server(t);
  const admin = await signIn("owner");
  const junior = await signIn("junior");
  for (const body of [
    { type: "string", key: "s", value: "v", ttl: 60_000 }, { type: "list", key: "l", value: ["a", "b"], ttl: 60_000 },
    { type: "set", key: "st", value: ["a"], ttl: 60_000 }, { type: "json", key: "j", value: { a: 1 }, ttl: 60_000 },
    { type: "hash", name: "h", key: "f", value: "v", ttl: 60_000 }
  ]) {
    const reply = await admin("POST", "/api/keys", body);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.ok(await db.ttl(body.name ?? body.key) > 50_000, body.type);
  }
  const rows = (await admin("GET", "/api/keys?limit=50")).body.entries;
  assert.ok(rows.find((row) => row.rawKey === "s:s").expiresAt > Date.now());
  await db.hset("h", "g", 1);
  assert.deepEqual((await admin("POST", "/api/keys/ttl", { key: "h:h:f", ttl: 5_000_000 })).status, 200);
  assert.ok(await db.ttl("h") > 4_000_000, "both fields expire");
  assert.deepEqual((await admin("POST", "/api/keys/ttl", { key: "h:h:f", ttl: null })).body, { ttl: -1 });
  assert.equal((await admin("POST", "/api/keys/ttl", { key: "s:none", ttl: 1000 })).status, 404);
  assert.equal((await admin("POST", "/api/keys/ttl", { key: "s:s", ttl: 0 })).status, 400);
  assert.equal((await junior("POST", "/api/keys/ttl", { key: "s:s", ttl: 1000 })).status, 403);
});

test("storage report: sizes by type and namespace, largest keys, expiry; maintenance is for the admin", async (t) => {
  const { db, signIn } = await server(t);
  await db.set("big", "x".repeat(5000));
  await db.hmset("client:web-1:h", { a: 1, b: 2 });
  await db.set("soon", 1, { ttl: 60_000 });
  const admin = await signIn("owner");
  const junior = await signIn("junior");
  const { body } = await admin("GET", "/api/storage?fresh=1");
  assert.equal(body.usage.keys, 3);
  assert.equal(body.usage.records, 4);
  assert.equal(body.usage.largest[0].key, "big");
  assert.ok(body.usage.disk.totalBytes > 0 && body.disk.freeBytes > 0);
  assert.equal(body.usage.expiry.withinHour, 1);
  assert.equal(typeof body.storagePath, "string");
  assert.equal((await junior("GET", "/api/storage")).body.storagePath, undefined);
  assert.equal((await junior("POST", "/api/maintenance", { action: "compact" })).status, 403);
  assert.equal((await admin("POST", "/api/maintenance", { action: "compact" })).status, 200);
  assert.equal((await admin("POST", "/api/maintenance", { action: "check" })).body.result.ok, true);
  assert.equal((await admin("POST", "/api/maintenance", { action: "restore" })).status, 400);
  await admin("POST", "/api/maintenance", { action: "readonly", readOnly: true });
  await assert.rejects(db.set("x", 1), { name: "ReadOnlyError" });
  await admin("POST", "/api/maintenance", { action: "readonly", readOnly: false });
  await db.set("x", 1);
});

test("backup routes: create, download, upload, restore; admin only", async (t) => {
  const { db, signIn } = await server(t);
  const admin = await signIn("owner");
  const junior = await signIn("junior");
  await db.set("a", 1);
  const created = await admin("POST", "/api/backups", { action: "create" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const { name } = created.body.result;
  const file = await admin("GET", `/api/backups/file?name=${name}`);
  assert.equal(file.response.headers.get("content-disposition"), `attachment; filename="${name}"`);
  assert.equal((await admin("POST", "/api/backups/file?name=copy.ssdbak", file.body)).status, 200);
  assert.equal((await admin("POST", "/api/backups/file?name=bad.ssdbak", Buffer.from("nope"))).status, 400);
  await db.set("a", 2);
  assert.equal((await admin("POST", "/api/backups", { action: "restore", name: "copy.ssdbak" })).status, 200);
  assert.equal(await db.get("a"), 1);
  assert.equal((await admin("GET", "/api/backups/file?name=..%2F..%2Fsecret")).status, 400);
  assert.equal((await admin("POST", "/api/backups", { action: "connect", storage: { endpoint: "nonsense" } })).status, 400);
  for (const [method, path, body] of [["GET", "/api/backups"], ["POST", "/api/backups", { action: "create" }], ["GET", `/api/backups/file?name=${name}`]]) {
    assert.equal((await junior(method, path, body)).status, 403);
  }
  assert.equal((await admin("GET", "/api/backups")).body.backups.length, 3, "two backups and the safety copy");
});

test("one identity, three transports: HTTP, Redis and the native client see the same keys", async (t) => {
  const { db, port, post } = await server(t);
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0 });
  const native = await connect(`ssdiskdb://${KEY}@127.0.0.1:${port}/web-1`);
  t.after(() => native.close());
  const redis = require("redis").createClient({ url: `redis://web-1:${KEY}@${address}` });
  redis.on("error", () => {});
  await redis.connect();
  t.after(() => { if (redis.isOpen) redis.destroy(); });
  await redis.set("k", "from redis");
  assert.equal(await post("get", "k"), "from redis");
  assert.equal(await native.get("k"), "from redis");
});
