const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { openDb } = require("./helpers.cjs");
const { hashPassword, verifyPassword } = require("../dist/cjs/core/config-store.js");
const { LoginThrottle } = require("../dist/cjs/core/auth.js");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

async function dashboard(t) {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const login = (username, password) => fetch(`http://127.0.0.1:${port}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  return { db, port, login };
}

test("new password hashes are salted scrypt and verify", () => {
  const first = hashPassword("correct horse");
  const second = hashPassword("correct horse");
  assert.match(first, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.notEqual(first, second, "each hash has its own salt");
  assert.deepEqual(verifyPassword("correct horse", first), { ok: true, needsRehash: false });
  assert.equal(verifyPassword("wrong horse", first).ok, false);
  assert.deepEqual(verifyPassword("legacy", sha256("legacy")), { ok: true, needsRehash: true });
  assert.equal(verifyPassword("other", sha256("legacy")).ok, false);
  assert.equal(verifyPassword("x", "").ok, false);
  assert.equal(verifyPassword("x", "scrypt$bad").ok, false);
});

test("a stored hash may not make a sign-in use more than 64 MiB", () => {
  // 128 * N * r bytes: N = 2^17, r = 8 needs 128 MiB. A real hash for the
  // right password, so only the memory bound can refuse it.
  const salt = crypto.randomBytes(16);
  const params = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
  const hash = crypto.scryptSync("right", salt, 32, params);
  const stored = ["scrypt", params.N, params.r, params.p, salt.toString("base64"), hash.toString("base64")].join("$");
  assert.deepEqual(verifyPassword("right", stored), { ok: false, needsRehash: false });
});

test("a legacy SHA-256 admin and sub-account sign in and are upgraded to scrypt", async (t) => {
  const { db, login } = await dashboard(t);
  db.config.setAdmin("legacy-admin", sha256("legacy-admin-pw"));
  db.config.upsertSubaccount("legacy-reader", sha256("legacy-reader-pw"), "junior");
  assert.equal((await login("legacy-admin", "legacy-admin-pw")).status, 200);
  assert.equal((await login("legacy-reader", "legacy-reader-pw")).status, 200);
  assert.match(db.config.getAdmin().passwordHash, /^scrypt\$/);
  assert.match(db.config.getSubaccount("legacy-reader").passwordHash, /^scrypt\$/);
  assert.equal(db.config.getSubaccount("legacy-reader").role, "junior");
  assert.equal((await login("legacy-admin", "legacy-admin-pw")).status, 200, "still signs in after the upgrade");
});

test("the sixth wrong password in 15 minutes is refused with 429 and Retry-After", async (t) => {
  const { db, login } = await dashboard(t);
  db.config.setAdmin("owner", hashPassword("owner-password"));
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal((await login("owner", `wrong-${attempt}`)).status, 401, `attempt ${attempt}`);
  }
  const blocked = await login("owner", "wrong-6");
  assert.equal(blocked.status, 429);
  const retryAfter = Number(blocked.headers.get("retry-after"));
  assert.ok(retryAfter > 0 && retryAfter <= 900, `Retry-After ${retryAfter}`);
  assert.equal((await login("owner", "owner-password")).status, 429, "the right password waits too");
  // Another account from the same address is not locked out.
  db.config.upsertSubaccount("reader", hashPassword("reader-password"), "junior");
  assert.equal((await login("reader", "reader-password")).status, 200);
});

test("LoginThrottle allows five failures per window and forgets on success", () => {
  let now = 1_000_000;
  const throttle = new LoginThrottle(5, 15 * 60_000, () => now);
  for (let i = 0; i < 5; i++) {
    assert.equal(throttle.check("ip|user"), 0);
    throttle.fail("ip|user");
  }
  assert.equal(throttle.check("ip|user"), 15 * 60_000);
  now += 10 * 60_000;
  assert.equal(throttle.check("ip|user"), 5 * 60_000);
  now += 5 * 60_000 + 1;
  assert.equal(throttle.check("ip|user"), 0, "allowed once the window has passed");
  throttle.fail("ip|user");
  throttle.succeed("ip|user");
  for (let i = 0; i < 5; i++) throttle.fail("ip|user");
  assert.ok(throttle.check("ip|user") > 0);
  assert.equal(throttle.check("ip|other"), 0);
});
