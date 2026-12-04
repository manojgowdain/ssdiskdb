const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { connect, tempDir } = require("./helpers.cjs");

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

function request(url, ca, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { ca, method: options.method ?? "GET", headers: options.headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

function run(args, env = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 30_000 });
}

test("start --tls-key/--tls-cert serves the dashboard over HTTPS and gRPC over TLS", { skip: !hasOpenssl }, async (t) => {
  const storagePath = tempDir("ssdiskdb-https-");
  const certs = tempDir("ssdiskdb-https-certs-");
  const file = (name) => path.join(certs, name);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", file("server.key"), "-out", file("server.crt"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  const ca = fs.readFileSync(file("server.crt"));
  assert.equal(run(["credentials", "--username", "owner", "--password", "owner-password", "--path", storagePath]).status, 0);
  assert.equal(run(["server", "add", "tls-app", "tls-app-key-1", "--path", storagePath]).status, 0);

  const port = await freePort();
  const grpcPort = await freePort();
  const child = spawn(process.execPath, [cli, "start", "--port", String(port), "--grpc-port", String(grpcPort), "--path", storagePath,
    "--tls-key", file("server.key"), "--tls-cert", file("server.crt")], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SSDISKDB_USERNAME: "", SSDISKDB_PASSWORD: "" } });
  let output = "";
  t.after(async () => {
    if (child.exitCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(certs, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`start timed out:\n${output}`)), 20_000);
    const onData = (chunk) => { output += chunk; if (output.includes("Press Ctrl+C")) { clearTimeout(timer); resolve(); } };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`start exited with ${code}:\n${output}`)); });
  });
  assert.match(output, new RegExp(`Dashboard is running at: https://0\.0\.0\.0:${port}`));
  assert.match(output, /gRPC server is listening at: .* \(TLS\)/);

  const health = await request(`https://127.0.0.1:${port}/health`, ca);
  assert.equal(health.status, 200);
  const login = await request(`https://127.0.0.1:${port}/api/login`, ca, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "owner-password" })
  });
  assert.equal(login.status, 200);
  assert.match(String(login.headers["set-cookie"]), /; Secure/, "the session cookie is Secure over HTTPS");

  const client = await connect({ grpcTarget: `127.0.0.1:${grpcPort}`, apiKey: "tls-app-key-1", serverId: "tls-app", grpcTls: { rootCert: ca, serverName: "localhost" } });
  t.after(() => client.close());
  await client.set("over-tls", "yes");
  assert.equal(await client.get("over-tls"), "yes");
});

test("start refuses half a TLS configuration", async (t) => {
  const storagePath = tempDir("ssdiskdb-https-half-");
  t.after(() => fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const result = run(["start", "--port", String(await freePort()), "--grpc-port", "0", "--path", storagePath, "--tls-key", "missing.key"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires both --tls-key and --tls-cert/);
});
