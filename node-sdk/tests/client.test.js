const test = require("node:test");
const assert = require("node:assert/strict");
const sdk = require("../dist/cjs/index.js");

const K = "ssdb_0123456789abcdef";
const parse = (uri) => sdk.parseConnectionString(uri);

test("ssdiskdb:// selects gRPC; a public host without a port uses TLS on 443", () => {
  assert.deepEqual(parse(`ssdiskdb://${K}@db.example.com/app`),
    { transport: "grpc", grpcTarget: "db.example.com:443", grpcTls: {}, apiKey: K, serverId: "app" });
});

test("ssdiskdb:// with a port is a direct gRPC endpoint: plaintext on loopback, TLS elsewhere", () => {
  for (const host of ["127.0.0.1:8972", "localhost:8972", "[::1]:8972"]) {
    assert.deepEqual(parse(`ssdiskdb://${K}@${host}/app`), { transport: "grpc", grpcTarget: host, apiKey: K, serverId: "app" }, host);
  }
  assert.deepEqual(parse(`ssdiskdb://${K}@db.internal:8972/app`),
    { transport: "grpc", grpcTarget: "db.internal:8972", grpcTls: {}, apiKey: K, serverId: "app" });
  assert.deepEqual(parse(`ssdiskdb://${K}@db.internal:8972/app?tls=false`),
    { transport: "grpc", grpcTarget: "db.internal:8972", apiKey: K, serverId: "app" });
  assert.deepEqual(parse(`ssdiskdb://${K}@127.0.0.1:8972/app?tls=true`),
    { transport: "grpc", grpcTarget: "127.0.0.1:8972", grpcTls: {}, apiKey: K, serverId: "app" });
});

test("legacy transport aliases keep their 0.x meaning", () => {
  assert.deepEqual(parse(`ssdiskdb+grpc://${K}@127.0.0.1:8972/app`),
    { transport: "grpc", grpcTarget: "127.0.0.1:8972", apiKey: K, serverId: "app" });
  assert.deepEqual(parse(`ssdiskdb+http://${K}@127.0.0.1:8971/app`),
    { transport: "http", remoteUrl: "http://127.0.0.1:8971", apiKey: K, serverId: "app" });
  assert.deepEqual(parse(`ssdiskdb+https://${K}@db.example.com/app`),
    { transport: "http", remoteUrl: "https://db.example.com", apiKey: K, serverId: "app" });
});

test("bad URIs are refused, and the API key never appears in the error", () => {
  for (const uri of [`ssdiskdb://${K}@db.example.com`, `ssdiskdb://${K}@db.example.com/app?tls=maybe`, `ssdiskdb://${K}@db.example.com:99999/app`]) {
    assert.throws(() => parse(uri), (error) => /connection URI/.test(error.message) && !error.message.includes(K), uri);
  }
  assert.throws(() => parse("ssdiskdb+encry://k@h/s"), /encryption has been removed/);
});

test("redactConnectionString hides the API key", () => {
  assert.equal(sdk.redactConnectionString(`ssdiskdb://${K}@db.example.com/app`), "ssdiskdb://<redacted>@db.example.com/app");
  assert.equal(sdk.redactConnectionString(`ssdiskdb+grpc://${K}@127.0.0.1:8972/app`), "ssdiskdb+grpc://<redacted>@127.0.0.1:8972/app");
});

test("a failed connection names the target but not the API key", async () => {
  for (const uri of [`ssdiskdb://${K}@127.0.0.1:1/app`, `ssdiskdb+http://${K}@127.0.0.1:1/app`]) {
    await assert.rejects(sdk.connect(uri, { requestTimeoutMs: 2000 }), (error) => {
      assert.ok(!error.message.includes(K), error.message);
      assert.match(error.message, /127\.0\.0\.1:1/);
      return true;
    }, uri);
  }
});

test("embedded mode is gone: folders, storagePath and new SSDiskDB() explain what to do", async () => {
  for (const args of [["./ssdb-local-db"], [{ storagePath: "./data" }], [{ startDashboard: true }]]) {
    await assert.rejects(sdk.connect(...args), (error) => error.message === sdk.EMBEDDED_MODE_REMOVED);
  }
  assert.throws(() => new sdk.SSDiskDB(), (error) => error.message === sdk.EMBEDDED_MODE_REMOVED);
  assert.equal(sdk.default, sdk.SSDiskDB);
  assert.match(sdk.EMBEDDED_MODE_REMOVED, /ssdiskdb-server/);
  assert.match(sdk.EMBEDDED_MODE_REMOVED, /https:\/\/ssdiskdb\.js\.org\/guides\/upgrade-to-1-0\/#node-sdk/);
});

test("encryptionKey and missing settings are refused before any network call", async () => {
  await assert.rejects(sdk.connect({ remoteUrl: "http://127.0.0.1:1", apiKey: "k", encryptionKey: "x" }), /encryption has been removed/);
  await assert.rejects(sdk.connect({ remoteUrl: "http://127.0.0.1:1" }), /apiKey is required/);
  await assert.rejects(sdk.connect({}), /connection URI/);
});

test("the module loads without native storage modules", () => {
  const loaded = Object.keys(require.cache);
  for (const name of ["level", "classic-level", "better-sqlite3"]) {
    assert.ok(!loaded.some((file) => file.includes(`${require("node:path").sep}${name}${require("node:path").sep}`)), `${name} was loaded`);
  }
});

test("gRPC that reaches an HTTP port explains the 1.0 transport change", async (t) => {
  const http2 = require("node:http2");
  const server = http2.createServer((_req, res) => { res.statusCode = 404; res.end("not found"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  await assert.rejects(sdk.connect(`ssdiskdb://${K}@127.0.0.1:${port}/app`, { requestTimeoutMs: 3000 }), (error) => {
    assert.match(error.message, /HTTP port/);
    assert.match(error.message, /ssdiskdb\+http:\/\//);
    assert.ok(!error.message.includes(K));
    return true;
  });
  // ?tls=true makes the same endpoint a TLS connection, which the plaintext server cannot answer.
  await assert.rejects(sdk.connect(`ssdiskdb://${K}@127.0.0.1:${port}/app?tls=true`, { requestTimeoutMs: 3000 }), /\(grpc, TLS\)/);
});

// Step 10.4: the transport option.
const browser = require("../dist/cjs/browser.js");

test("type chooses the transport of a plain ssdiskdb:// URI", () => {
  assert.deepEqual(sdk.parseConnectionString(`ssdiskdb://${K}@127.0.0.1:8972/app`, "grpc"),
    { transport: "grpc", grpcTarget: "127.0.0.1:8972", apiKey: K, serverId: "app" });
  assert.deepEqual(sdk.parseConnectionString(`ssdiskdb://${K}@127.0.0.1:8971/app`, "http"),
    { transport: "http", remoteUrl: "http://127.0.0.1:8971", apiKey: K, serverId: "app" });
  assert.deepEqual(sdk.parseConnectionString(`ssdiskdb://${K}@db.example.com/app`, "https"),
    { transport: "http", remoteUrl: "https://db.example.com", apiKey: K, serverId: "app" });
  // Without a type, Node, Bun and Deno use gRPC: no +grpc needed.
  assert.equal(sdk.parseConnectionString(`ssdiskdb://${K}@127.0.0.1:8972/app`).transport, "grpc");
});

test("a type that disagrees with an alias, a bad type, and tls with HTTP are refused", () => {
  for (const [uri, type] of [[`ssdiskdb+grpc://${K}@h:1/app`, "http"], [`ssdiskdb+http://${K}@h:1/app`, "https"], [`ssdiskdb+https://${K}@h/app`, "grpc"]]) {
    assert.throws(() => sdk.parseConnectionString(uri, type), (e) => /disagrees/.test(e.message) && !e.message.includes(K), `${uri} ${type}`);
  }
  assert.equal(sdk.parseConnectionString(`ssdiskdb+http://${K}@h:1/app`, "http").remoteUrl, "http://h:1");
  assert.equal(sdk.parseConnectionString(`ssdiskdb+grpc://${K}@h:1/app`, "grpc").grpcTarget, "h:1");
  assert.throws(() => sdk.parseConnectionString(`ssdiskdb://${K}@h:1/app`, "tcp"), /type must be "grpc", "http" or "https"/);
  assert.throws(() => sdk.parseConnectionString(`ssdiskdb://${K}@h:1/app?tls=true`, "http"), /tls is set by the transport/);
});

test("connect() checks type against transport before any network call", async () => {
  await assert.rejects(sdk.connect(`ssdiskdb://${K}@127.0.0.1:1/app`, { type: "ftp" }), /type must be/);
  await assert.rejects(sdk.connect({ remoteUrl: "http://127.0.0.1:1", apiKey: K, type: "grpc" }), /grpcTarget is required/);
  await assert.rejects(sdk.connect({ grpcTarget: "127.0.0.1:1", apiKey: K, transport: "grpc", type: "http" }), /disagrees with transport/);
});

test("connect(uri, { type: \"http\" }) uses the REST API at that address", async (t) => {
  const http = require("node:http");
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(req.url === "/api/handshake" ? JSON.stringify({ success: true }) : JSON.stringify({ result: "v" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const db = await sdk.connect(`ssdiskdb://${K}@127.0.0.1:${server.address().port}/app`, { type: "http" });
  try {
    assert.equal(db.constructor.name, "HttpSSDiskDBClient");
    assert.ok(seen.includes("GET /api/handshake"), seen.join(", "));
  } finally {
    await db.close();
  }
});

test("in a browser the default is https (http for localhost) and gRPC is refused", async () => {
  assert.deepEqual(browser.parseConnectionString(`ssdiskdb://${K}@db.example.com/app`),
    { transport: "http", remoteUrl: "https://db.example.com", apiKey: K, serverId: "app" });
  assert.equal(browser.parseConnectionString(`ssdiskdb://${K}@127.0.0.1:8971/app`).remoteUrl, "http://127.0.0.1:8971");
  assert.equal(browser.parseConnectionString(`ssdiskdb://${K}@localhost:8971/app`).remoteUrl, "http://localhost:8971");
  assert.equal(browser.parseConnectionString(`ssdiskdb://${K}@db.example.com:8971/app`, "http").remoteUrl, "http://db.example.com:8971");
  for (const [uri, type] of [[`ssdiskdb://${K}@db.example.com/app`, "grpc"], [`ssdiskdb+grpc://${K}@h:1/app`, undefined]]) {
    assert.throws(() => browser.parseConnectionString(uri, type), (e) => /Browsers cannot open gRPC/.test(e.message) && !e.message.includes(K));
    await assert.rejects(browser.connect(uri, type ? { type } : undefined), /Browsers cannot open gRPC/);
  }
  await assert.rejects(browser.connect({ grpcTarget: "127.0.0.1:1", apiKey: K }), /Browsers cannot open gRPC/);
  assert.throws(() => new browser.SSDiskDB(), /remote client/);
});

test("the browser entry loads no gRPC code", () => {
  const { execFileSync } = require("node:child_process");
  const loaded = execFileSync(process.execPath, ["-e",
    "require(process.argv[1]); console.log(Object.keys(require.cache).filter((f) => /grpc/.test(f)).join(','))",
    require.resolve("../dist/cjs/browser.js")], { encoding: "utf8" }).trim();
  assert.equal(loaded, "");
  const pkg = require("../package.json");
  assert.equal(pkg.exports["."].browser.default, "./dist/esm/browser.js");
  assert.equal(Object.keys(pkg.exports["."])[0], "browser", "bundlers must see the browser condition first");
});

test("Redis-style transactions are refused with what to use instead, on both transports", async (t) => {
  const { HttpSSDiskDBClient, GrpcSSDiskDBClient } = sdk;
  const http = new HttpSSDiskDBClient("http://127.0.0.1:1", K, "app");
  const grpc = new GrpcSSDiskDBClient({ target: "127.0.0.1:1", apiKey: K, serverId: "app" });
  t.after(() => Promise.all([http.close(), grpc.close()]));
  for (const client of [http, grpc]) {
    for (const method of ["multi", "exec", "discard", "watch", "unwatch"]) {
      await assert.rejects(client[method]([]), (error) => error.message.startsWith(`${method}() is not available`) && /atomic\(\)/.test(error.message));
    }
    for (const method of ["pubsubChannels", "pubsubNumsub"]) await assert.rejects(client[method]("a"), /Redis library/);
  }
});
