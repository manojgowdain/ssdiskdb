// Tests the CLI inside the container, app permissions, backup and restore, and that data survives a
// restart and a kill. It restarts the test server: run it when run.mjs is not running.  node cli.mjs
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const here = dirname(fileURLToPath(import.meta.url)), eq = assert.deepEqual, box = "ssdb-release-ssdiskdb-1";
const { connect } = await import(pathToFileURL(createRequire(join(here, "node/x.js")).resolve("@manojgowdain/ssdiskdb")));
const docker = (args, input) => { const r = spawnSync("docker", args, { encoding: "utf8", input, timeout: 60_000 }); return { code: r.status, out: (r.stdout + r.stderr).trim() }; };
const raw = (...args) => docker(["exec", "-i", "-u", "ssdiskdb", box, "ssdiskdb", ...args]);
const cli = (...args) => { const r = raw(...args); assert.equal(r.code, 0, `${args.slice(0, 2).join(" ")}: ${r.out}`); return r.out; };
const refuses = (...args) => assert.notEqual(raw(...args).code, 0, `${args.join(" ")} should fail`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const healthy = async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch("http://localhost:8971/health")).ok && (await fetch("http://localhost:8970/healthz")).ok) return; } catch {} await sleep(250); } throw new Error("not healthy after 30 s"); };
const keyOf = (text) => text.match(/ssdb_[A-Za-z0-9_-]+/)[0];
const open = (key, app = "cli-app") => connect(`ssdiskdb://${key}@localhost:8972/${app}`);
const kept = Object.fromEntries(readFileSync(join(here, ".env"), "utf8").trim().split(/\r?\n/).map((l) => l.split("=")));
raw("server", "remove", "cli-app");
let key;
const tests = {
  "set, get, ttl, expire, persist, scan, del": () => { cli("set", "cli:a", '{"n":1}', "--json", "--ttl", "10m"); eq(JSON.parse(cli("get", "cli:a")), { n: 1 }); assert(Number(cli("ttl", "cli:a")) > 500_000); cli("persist", "cli:a"); eq(cli("ttl", "cli:a"), "-1"); cli("expire", "cli:a", "60000"); assert(cli("scan", "cli:").includes("cli:a")); refuses("del", "cli:a"); cli("del", "cli:a", "--yes"); eq(raw("get", "cli:a").code, 1); },
  "db call": () => { eq(cli("db", "call", "incrby", '["cli:n", 5]'), "5"); refuses("db", "call", "del", '["cli:n"]'); cli("db", "call", "del", '["cli:n"]', "--yes"); refuses("db", "call", "nothing", "[]"); },
  "health, info, usage, check, compact, doctor": () => { for (const c of ["health", "info", "usage", "check", "compact", "doctor", "status", "version"]) if (c !== "status") cli(c); eq(JSON.parse(cli("check")).ok, true); },
  "apps: add, block, new key, remove": async () => { key = keyOf(cli("server", "add", "cli-app")); let db = await open(key); await db.set("x", 1); await db.close(); cli("server", "block", "cli-app"); await assert.rejects(open(key)); cli("server", "block", "cli-app"); const next = keyOf(cli("server", "reissue", "cli-app")); await assert.rejects(open(key)); key = next; db = await open(key); eq(await db.get("x"), 1); await db.close(); },
  "apps: read-only key, key patterns, request limit": async () => { let db = await open(key); await db.set("cache:a", 1); await db.set("secret", 1); cli("server", "scopes", "cli-app", "--permissions", "read", "--keys", "cache:*"); eq(await db.get("cache:a"), 1); await assert.rejects(db.set("cache:a", 2)); await assert.rejects(db.get("secret")); cli("server", "scopes", "cli-app", "--permissions", "read,write", "--rate", "5/10s"); let refused = 0; for (let i = 0; i < 12; i++) await db.get("cache:a").catch(() => { refused++; }); assert(refused >= 6, `only ${refused} refused`); cli("server", "scopes", "cli-app", "--full"); await db.set("secret", 2); await db.close(); },
  "read-only mode": async () => { cli("readonly", "on", "--reason", "test"); const db = await open(key); try { await assert.rejects(db.set("x", 2)); eq(await db.get("x"), 1); } finally { cli("readonly", "off"); } await db.set("x", 1); await db.close(); },
  "backup, verify, restore, and a safety copy": async () => { const db = await open(key); await db.set("b", "before"); await db.hset("bh", "f", 1); await db.queue("bq").add("job"); cli("backups", "create"); const list = JSON.parse(cli("backups", "list", "--json")); const files = (list.backups ?? list.items ?? list.entries).map((b) => b.name); const name = files.filter((n) => !n.startsWith("auto-") && !n.startsWith("before-")).sort().at(-1); await db.set("b", "after"); await db.del("bh"); refuses("backups", "restore", name); cli("backups", "restore", name, "--yes"); eq(await db.get("b"), "before"); eq(await db.hget("bh", "f"), 1); eq((await db.queue("bq").counts()).waiting, 1); assert(cli("backups", "list").includes("before-restore")); await db.queue("bq").delete(); await db.close(); },
  "encrypted backup file": async () => { docker(["exec", "-i", "-u", "ssdiskdb", box, "sh", "-c", "cat > /tmp/pass"], "a long secret\n"); const file = `/data/ssdb-local-db/backups/enc-${Date.now()}.ssdbak`; cli("backup", file, "--encrypt", "--passphrase-file", "/tmp/pass"); cli("verify", file, "--passphrase-file", "/tmp/pass"); refuses("restore", file, "--yes"); cli("restore", file, "--yes", "--passphrase-file", "/tmp/pass"); },
  "export and import": async () => { cli("export", "/tmp/all.jsonl"); const db = await open(key); await db.del("b"); cli("import", "/tmp/all.jsonl", "--yes"); eq(await db.get("b"), "before"); await db.close(); },
  "dashboard accounts": () => { assert(cli("subaccount", "list") !== undefined); },
  "data survives a restart": async () => { let db = await open(key); await db.set("r", "kept"); const lease = await db.lock("long", { ttl: 600_000, owner: "me" }).acquire(); await db.queue("rq").add({ n: 1 }); await db.close(); eq(docker(["restart", "-t", "20", box]).code, 0); await healthy(); db = await open(key); eq(await db.get("r"), "kept"); eq((await db.queue("rq").counts()).waiting, 1); eq(await db.lock("long").isValid(lease.token), true); await db.close(); },
  "data survives a kill": async () => { let db = await open(key); for (let i = 0; i < 500; i++) await db.set(`kill:${i}`, i); docker(["kill", box]); docker(["start", box]); await healthy(); await db.close().catch(() => {}); db = await open(key); eq((await db.scanKeys({ match: "kill:*", count: 1000 })).keys.length, 500); eq(JSON.parse(cli("check")).ok, true); await db.close(); },
  "the SDKs' data is still there": async () => { for (const app of ["node", "python", "go"]) { const db = await open(kept[`${app.toUpperCase()}_KEY`], `${app}-app`); for (const t of ["grpc", "http"]) eq(await db.get(`${app}-${t}:kept`), { from: app }); await db.close(); } }
};
let failed = 0;
for (const [name, run] of Object.entries(tests)) { try { await run(); console.log("PASS", name); } catch (e) { failed++; console.log("FAIL", name, "--", String(e.message).replace(/ssdb_[\w-]+/g, "<key>").replace(/\s+/g, " ").slice(0, 400)); } }
console.log(`cli: ${Object.keys(tests).length - failed}/${Object.keys(tests).length}`);
process.exit(failed ? 1 : 0);
