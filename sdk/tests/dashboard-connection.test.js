// The dashboard's Connect page: real listeners, the public address, and HTTPS
// certificates uploaded from the browser and used by `ssdiskdb start`.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { openDb, tempDir } = require("./helpers.cjs");
const { normalizeHost, certificateCovers } = require("../dist/cjs/dashboard/connection.js");

const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");
const hasOpenssl = spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** A self-signed certificate and its key, as PEM text. */
function certificate(t, names = "DNS:localhost,IP:127.0.0.1", subject = "/CN=localhost") {
  const folder = tempDir("ssdiskdb-connect-certs-");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const key = path.join(folder, "key.pem");
  const cert = path.join(folder, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
    "-subj", subject, "-addext", `subjectAltName=${names}`], { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  return { key: fs.readFileSync(key, "utf8"), cert: fs.readFileSync(cert, "utf8") };
}

async function dashboard(t) {
  const port = await freePort();
  const { db, storagePath } = await openDb(t, { startDashboard: true, dashboardPort: port });
  const base = `http://127.0.0.1:${port}`;
  db.config.setAdmin("owner", crypto.createHash("sha256").update("owner-password").digest("hex"));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-password" })
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (pathname, method = "GET", body) => {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: { Cookie: cookie, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: response.status, text, json };
  };
  return { db, port, storagePath: storagePath ?? db.storagePath, call };
}

test("domains are cleaned up and checked", () => {
  assert.equal(normalizeHost("https://DB.Example.com:8443/path", "Domain"), "db.example.com");
  assert.equal(normalizeHost("db.example.com.", "Domain"), "db.example.com");
  assert.equal(normalizeHost("203.0.113.7", "Domain"), "203.0.113.7");
  assert.equal(normalizeHost("", "Domain"), undefined);
  assert.throws(() => normalizeHost("not a domain!", "Domain"), /Domain must be a domain/);
  assert.equal(certificateCovers(["*.example.com"], "db.example.com"), true);
  assert.equal(certificateCovers(["*.example.com"], "a.db.example.com"), false, "a wildcard covers one level only");
  assert.equal(certificateCovers(["example.com"], "db.example.com"), false);
});

test("the Connect page sees the real listeners and saves a public address", async (t) => {
  const { port, call } = await dashboard(t);
  const first = await call("/api/connection");
  assert.equal(first.status, 200);
  assert.equal(first.json.listeners.dashboard.port, port);
  assert.equal(first.json.listeners.dashboard.tls, false);
  assert.deepEqual(first.json.settings, { https: "none" });
  assert.equal(first.json.canEdit, true);

  const saved = await call("/api/connection", "PUT", { domain: "https://DB.Example.com/", https: "proxy", publicPort: "443", redisHost: "" });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.settings, { https: "proxy", domain: "db.example.com", publicPort: 443 });
  assert.deepEqual((await call("/api/connection")).json.settings, saved.json.settings, "kept");

  assert.equal((await call("/api/connection", "PUT", { domain: "bad domain!", https: "proxy" })).status, 400);
  assert.equal((await call("/api/connection", "PUT", { https: "sometimes" })).status, 400);
  assert.equal((await call("/api/connection", "PUT", { https: "none", publicPort: 70000 })).status, 400);
});

test("an uploaded certificate is checked, stored and removed", { skip: !hasOpenssl }, async (t) => {
  const { storagePath, call } = await dashboard(t);
  const good = certificate(t);
  const other = certificate(t);

  const mismatched = await call("/api/connection/tls", "POST", { cert: good.cert, key: other.key });
  assert.equal(mismatched.status, 400);
  assert.match(mismatched.text, /does not belong to this certificate/);
  assert.equal((await call("/api/connection/tls", "POST", { cert: "hello", key: good.key })).status, 400);
  assert.equal(fs.existsSync(path.join(storagePath, "tls", "cert.pem")), false, "nothing saved after a refusal");

  await call("/api/connection", "PUT", { domain: "db.example.com", https: "server" });
  const uploaded = await call("/api/connection/tls", "POST", good);
  assert.equal(uploaded.status, 200, uploaded.text);
  assert.equal(uploaded.json.applied, "restart", "a plain-HTTP dashboard switches to HTTPS at the next start");
  assert.equal(uploaded.json.tls.restartNeeded, true);
  assert.deepEqual(uploaded.json.tls.uploaded.names, ["localhost", "127.0.0.1"]);
  assert.equal(uploaded.json.tls.uploaded.selfSigned, true);
  assert.equal(uploaded.json.tls.coversDomain, false, "the certificate is for localhost, not db.example.com");
  assert.equal(fs.readFileSync(path.join(storagePath, "tls", "key.pem"), "utf8").trim(), good.key.trim());

  const removed = await call("/api/connection/tls", "DELETE");
  assert.equal(removed.status, 200);
  assert.equal(removed.json.tls.uploaded, null);
  assert.equal(fs.existsSync(path.join(storagePath, "tls", "cert.pem")), false);
});

test("ssdiskdb start serves HTTPS with the uploaded certificate, and a new upload applies at once", { skip: !hasOpenssl }, async (t) => {
  const storagePath = tempDir("ssdiskdb-connect-");
  const first = certificate(t);
  const second = certificate(t, "DNS:db.example.com,DNS:localhost,IP:127.0.0.1", "/CN=db.example.com");
  fs.mkdirSync(path.join(storagePath, "tls"), { recursive: true });
  fs.writeFileSync(path.join(storagePath, "tls", "cert.pem"), first.cert);
  fs.writeFileSync(path.join(storagePath, "tls", "key.pem"), first.key);
  assert.equal(spawnSync(process.execPath, [cli, "credentials", "--username", "owner", "--password", "owner-password", "--path", storagePath], { encoding: "utf8" }).status, 0);

  const port = await freePort();
  const grpcPort = await freePort();
  const child = spawn(process.execPath, [cli, "start", "--port", String(port), "--grpc-port", String(grpcPort), "--path", storagePath],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SSDISKDB_USERNAME: "", SSDISKDB_PASSWORD: "", SSDISKDB_TLS_KEY: "", SSDISKDB_TLS_CERT: "" } });
  let output = "";
  t.after(async () => {
    if (child.exitCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`start timed out:\n${output}`)), 20_000);
    const onData = (chunk) => { output += chunk; if (output.includes("Press Ctrl+C")) { clearTimeout(timer); resolve(); } };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`start exited with ${code}:\n${output}`)); });
  });
  assert.match(output, /Using the HTTPS certificate uploaded from the dashboard/);
  assert.match(output, new RegExp(`Dashboard is running at: https://0\\.0\\.0\\.0:${port}`));
  assert.match(output, /gRPC server is listening at: .* \(TLS\)/);

  const send = (pathname, { method = "GET", body, cookie, ca } = {}) => new Promise((resolve, reject) => {
    const req = https.request(`https://127.0.0.1:${port}${pathname}`, {
      method, ca, servername: "localhost",
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }
    }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });

  const login = await send("/api/login", { method: "POST", body: { username: "owner", password: "owner-password" }, ca: first.cert });
  assert.equal(login.status, 200, login.text);
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  const state = JSON.parse((await send("/api/connection", { cookie, ca: first.cert })).text);
  assert.equal(state.tls.active, true);
  assert.equal(state.tls.source, "dashboard");
  assert.equal(state.listeners.grpc.tls, true);

  const replaced = await send("/api/connection/tls", { method: "POST", body: second, cookie, ca: first.cert });
  assert.equal(replaced.status, 200, replaced.text);
  assert.equal(JSON.parse(replaced.text).applied, "now");
  const after = await send("/health", { ca: second.cert });
  assert.equal(after.status, 200, "new connections get the new certificate without a restart");

  const removed = JSON.parse((await send("/api/connection/tls", { method: "DELETE", cookie, ca: second.cert })).text);
  assert.equal(removed.tls.restartNeeded, true, "HTTPS keeps running until the next start");
});
