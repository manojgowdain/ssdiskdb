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

async function dashboard(t, { admin = true } = {}) {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  if (admin) await db.setCredentials("owner", crypto.createHash("sha256").update("correct-horse").digest("hex"));
  const base = `http://127.0.0.1:${port}`;
  return { db, port, base };
}

async function login(base, username = "owner", password = "correct-horse") {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}

test("the dashboard UI shell is served for every page, with a strict content security policy", async (t) => {
  const { base } = await dashboard(t, { admin: false });
  for (const route of ["/", "/setup?token=abc", "/keys"]) {
    const response = await fetch(`${base}${route}`);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.match(response.headers.get("content-security-policy"), /script-src 'self'/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const html = await response.text();
    assert.match(html, /<div id="root">/);
    assert.match(html, /SSDiskDB Insights/);
  }
});

test("hashed UI assets are cached for good; unknown assets are 404, not the shell", async (t) => {
  const { base } = await dashboard(t);
  const html = await (await fetch(`${base}/`)).text();
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
  const asset = await fetch(`${base}${script}`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type"), /javascript/);
  assert.match(asset.headers.get("cache-control"), /immutable/);
  assert.equal((await fetch(`${base}/assets/missing.js`)).status, 404);
});

test("GET /api/session reports setup, sign-in and the signed-in account", async (t) => {
  const { db, base } = await dashboard(t, { admin: false });
  assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { setupRequired: true, authenticated: false });

  await db.setCredentials("owner", crypto.createHash("sha256").update("correct-horse").digest("hex"));
  assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { setupRequired: false, authenticated: false });

  const cookie = await login(base);
  const session = await (await fetch(`${base}/api/session`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual(session, { setupRequired: false, authenticated: true, username: "owner", role: "admin", remote: false });
});

test("cookie-authenticated writes from another site are refused (CSRF)", async (t) => {
  const { db, port, base } = await dashboard(t);
  const cookie = await login(base);
  const write = (headers) => fetch(`${base}/api/keys`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "text/plain", ...headers },
    body: JSON.stringify({ type: "string", key: "csrf", value: "x" })
  });
  assert.equal((await write({ Origin: "http://localhost:9999" })).status, 403);
  assert.equal((await write({ "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await write({ "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal(await db.get("csrf"), undefined);

  assert.equal((await write({ Origin: `http://127.0.0.1:${port}`, "Sec-Fetch-Site": "same-origin" })).status, 200);
  assert.equal((await write({})).status, 200, "scripts without browser headers still work");
  assert.equal(await db.get("csrf"), "x");
});

test("dashboard operations use the wire format and the read-only rule of the service layer", async (t) => {
  const { db, base } = await dashboard(t);
  const cookie = await login(base);
  await db.set("bytes", Buffer.from([0, 1, 255]));
  const run = (body, headers = { Cookie: cookie }) => fetch(`${base}/api/operations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
  const reply = await (await run({ method: "mget", args: [["bytes", "missing"]], wire: 2 })).json();
  assert.deepEqual(reply.result, [{ $ssdb: "buffer", base64: "AAH/" }, { $ssdb: "undefined" }]);

  db.config.upsertSubaccount("intern", crypto.createHash("sha256").update("intern-password").digest("hex"), "junior");
  const juniorCookie = await login(base, "intern", "intern-password");
  assert.equal((await run({ method: "set", args: ["k", 1] }, { Cookie: juniorCookie })).status, 403);
  assert.equal((await run({ method: "get", args: ["k"] }, { Cookie: juniorCookie })).status, 200);
  assert.equal((await run({ method: "del", args: ["k"] })).status, 400, "destructive operations need confirmed: true");
});
