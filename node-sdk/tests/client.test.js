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
