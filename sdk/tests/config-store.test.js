const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Level } = require("level");
const { connect, tempDir, openDb } = require("./helpers.cjs");

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

test("accounts and allowed servers are stored in SQLite inside the database folder", async (t) => {
  const { db, storagePath } = await openDb(t);
  assert.ok(fs.existsSync(path.join(storagePath, "ssdiskdb-config.sqlite")));
  db.config.upsertServer("edge", { apiKey: "edge-api-key" });
  db.config.upsertSubaccount("reader", sha256("reader-password"), "junior");
  await db.setCredentials("owner", sha256("owner-password"));
  assert.deepEqual(await db.getCredentials(), { username: "owner", passwordHash: sha256("owner-password") });
  assert.equal(db.config.getServer("edge").apiKey, "edge-api-key");
  assert.equal(db.config.getSubaccount("reader").role, "junior");
  // Configuration is not part of the key space.
  assert.deepEqual((await db.getAllKeysPage({ limit: 50 })).entries, []);
  await db.flush();
  assert.equal(db.config.getServer("edge").apiKey, "edge-api-key");
});

test("settings written by older versions to LevelDB are imported once and removed", async () => {
  const storagePath = tempDir("ssdiskdb-legacy-config-");
  try {
    const legacy = new Level(storagePath);
    await legacy.open();
    await legacy.put("config:username", "legacy-admin");
    await legacy.put("config:password", sha256("legacy-password"));
    await legacy.put("config:server:edge", JSON.stringify({ apiKey: "legacy-edge-key", status: "blocked", registeredAt: 1000 }));
    await legacy.put("config:subaccount:reader", JSON.stringify({ passwordHash: sha256("reader-password"), role: "senior", createdAt: 2000 }));
    await legacy.put("s:user:1", "\u0000\"kept\"");
    await legacy.close();

    const db = await connect({ storagePath });
    try {
      assert.deepEqual(await db.getCredentials(), { username: "legacy-admin", passwordHash: sha256("legacy-password") });
      assert.deepEqual(db.config.getServer("edge"), { address: "edge", apiKey: "legacy-edge-key", status: "blocked", registeredAt: 1000 });
      assert.equal(db.config.getSubaccount("reader").role, "senior");
      assert.equal(await db.get("user:1"), "kept");
      assert.equal(await db.db.get("config:password"), undefined);
      assert.equal(await db.db.get("config:server:edge"), undefined);
    } finally {
      await db.close();
    }
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

test("a legacy database that relied on the built-in account must create one", async () => {
  const storagePath = tempDir("ssdiskdb-legacy-default-");
  try {
    const legacy = new Level(storagePath);
    await legacy.open();
    await legacy.put("s:user:1", "\u0000\"kept\"");
    await legacy.close();
    const db = await connect({ storagePath });
    try {
      assert.deepEqual(await db.getCredentials(), { username: "", passwordHash: "" });
    } finally {
      await db.close();
    }
  } finally {
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
});

test("client-side encryption is removed and fails loudly instead of storing plaintext", async (t) => {
  const storagePath = tempDir("ssdiskdb-no-encryption-");
  t.after(() => fs.rmSync(storagePath, { recursive: true, force: true }));
  await assert.rejects(connect({ storagePath, encryptionKey: "secret" }), /encryption has been removed/i);
  await assert.rejects(connect(storagePath, { encryptionKey: "secret" }), /encryption has been removed/i);
  await assert.rejects(connect("ssdiskdb+encry://key@127.0.0.1:1/edge?key=secret"), /encryption has been removed/i);
  await assert.rejects(connect("ssdiskdb+grpc+encry://key@127.0.0.1:1/edge?key=secret"), /encryption has been removed/i);
  assert.equal(fs.existsSync(path.join(storagePath, "CURRENT")), false);
});

test("values encrypted by older versions are reported instead of returned as ciphertext", async (t) => {
  const { db } = await openDb(t);
  await db.db.put("s:legacy-string", Buffer.concat([Buffer.from([0]), Buffer.from("gcm:v1:00:00:00")]), { valueEncoding: "buffer" });
  await db.db.put("s:legacy-binary", Buffer.from([2, 1, 2, 3]), { valueEncoding: "buffer" });
  await assert.rejects(db.get("legacy-string"), (error) => error.name === "LegacyEncryptedValueError" && /0\.3\.x/.test(error.message));
  await assert.rejects(db.get("legacy-binary"), (error) => error.name === "LegacyEncryptedValueError");
  await db.set("plain", { ok: true });
  assert.deepEqual(await db.get("plain"), { ok: true });
});

test("new account usernames are limited to letters, digits and . _ @ -", () => {
  const { validateAccountUsername } = require("../dist/cjs/core/config-store.js");
  for (const name of ['q"><img src=x>', "two words", "tab\tname", "<script>"]) {
    assert.match(validateAccountUsername(name) ?? "", /letters, digits/, name);
  }
  for (const name of ["owner", "ops.admin@example-1", "dev_2"]) assert.equal(validateAccountUsername(name), undefined, name);
});
