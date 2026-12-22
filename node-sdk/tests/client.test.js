const test = require("node:test");
const assert = require("node:assert/strict");
const sdk = require("../dist/cjs/index.js");

test("connection URIs parse to transport settings", () => {
  assert.deepEqual(sdk.parseConnectionString("ssdiskdb://ssdb_key@db.example.com/app"),
    { remoteUrl: "http://db.example.com", apiKey: "ssdb_key", serverId: "app" });
  assert.deepEqual(sdk.parseConnectionString("ssdiskdb+https://ssdb_key@db.example.com/app"),
    { remoteUrl: "https://db.example.com", apiKey: "ssdb_key", serverId: "app" });
  assert.deepEqual(sdk.parseConnectionString("ssdiskdb+grpc://ssdb_key@127.0.0.1:8972/app"),
    { grpcTarget: "127.0.0.1:8972", apiKey: "ssdb_key", serverId: "app" });
  assert.throws(() => sdk.parseConnectionString("ssdiskdb://no-server-id"), /Invalid connection URI/);
  assert.throws(() => sdk.parseConnectionString("ssdiskdb+encry://k@h/s"), /encryption has been removed/);
});

test("embedded mode is gone: folders, storagePath and new SSDiskDB() explain what to do", async () => {
  for (const args of [["./ssdb-local-db"], [{ storagePath: "./data" }], [{ startDashboard: true }]]) {
    await assert.rejects(sdk.connect(...args), (error) => error.message === sdk.EMBEDDED_MODE_REMOVED);
  }
  assert.throws(() => new sdk.SSDiskDB(), (error) => error.message === sdk.EMBEDDED_MODE_REMOVED);
  assert.equal(sdk.default, sdk.SSDiskDB);
  assert.match(sdk.EMBEDDED_MODE_REMOVED, /ssdiskdb-server/);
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
