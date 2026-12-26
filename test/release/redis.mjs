// MULTI/EXEC, WATCH, pub/sub and blocking reads over the Redis port, in a throwaway container.  node redis.mjs
// The Compose file does not open the Redis port, so this one is started for the test and removed.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const here = dirname(fileURLToPath(import.meta.url)), name = "ssdb-release-redis", eq = assert.deepEqual;
const { createClient } = createRequire(join(here, "node/x.js"))("redis");
const docker = (...args) => { const r = spawnSync("docker", args, { encoding: "utf8", timeout: 60_000 }); if (r.status) throw new Error(r.stderr); return r.stdout + r.stderr; };
// The engine opens the Redis port to other machines only with TLS and a password: make a throwaway certificate.
mkdirSync(join(here, "out"), { recursive: true });
const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", "key.pem", "-out", "cert.pem", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { cwd: join(here, "out"), env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
if (made.status) throw new Error(String(made.stderr));
chmodSync(join(here, "out/key.pem"), 0o644);
docker("run", "-d", "--rm", "--name", name, "-p", "127.0.0.1:16379:6379", "-v", `${join(here, "out")}:/tls:ro`, "-e", "SSDISKDB_RESP_KEY=/tls/key.pem", "-e", "SSDISKDB_RESP_CERT=/tls/cert.pem", "-e", "SSDISKDB_RESP_PORT=6379", "-e", "SSDISKDB_RESP_HOST=0.0.0.0", "-e", "SSDISKDB_RESP_PASSWORD=test-only", `manoj20002/ssdiskdb:${process.env.SSDISKDB_VERSION ?? "1.0.1"}`);
let failed = 0;
try {
  for (let i = 0; i < 60 && spawnSync("docker", ["exec", name, "ssdiskdb", "health"]).status; i++) await new Promise((r) => setTimeout(r, 300));
  const key = docker("exec", "-u", "ssdiskdb", name, "ssdiskdb", "server", "add", "app").match(/ssdb_[\w-]+/)[0];
  const open = async (url = `rediss://app:${key}@localhost:16379`) => { const c = createClient({ url, socket: { reconnectStrategy: false, tls: true, ca: readFileSync(join(here, "out/cert.pem")) } }); c.on("error", () => {}); await c.connect(); return c; };
  const a = await open(), b = await open();
  const tests = {
    "MULTI and EXEC": async () => { eq(await a.multi().set("x", "1").incr("x").get("x").exec(), ["OK", 2, "2"]); },
    "WATCH stops a changed transaction": async () => { await a.watch("x"); await b.set("x", "9"); await assert.rejects(a.multi().set("x", "0").exec()); eq(await b.get("x"), "9"); },
    "pub/sub": async () => { const c = await open(); const got = []; await c.subscribe("news", (m) => got.push(m)); eq(await a.publish("news", "hi"), 1); await new Promise((r) => setTimeout(r, 200)); eq(got, ["hi"]); await c.close(); },
    "blocking pop": async () => { const wait = b.blPop("jobs", 5); await a.rPush("jobs", "one"); eq((await wait).element, "one"); },
    "consumer group": async () => { await a.xGroupCreate("ev", "g", "0", { MKSTREAM: true }); const id = await a.xAdd("ev", "*", { n: "1" }); const [s] = await a.xReadGroup("g", "c", { key: "ev", id: ">" }); eq(s.messages[0].message.n, "1"); eq(await a.xAck("ev", "g", id), 1); },
    "wrong password refused": async () => { await assert.rejects(open("rediss://app:wrong@localhost:16379")); }
  };
  for (const [test, run] of Object.entries(tests)) { try { await run(); console.log("PASS", test); } catch (e) { failed++; console.log("FAIL", test, "--", e.message); } }
  await a.close(); await b.close();
} finally { spawnSync("docker", ["stop", "-t", "3", name]); }
process.exit(failed ? 1 : 0);
