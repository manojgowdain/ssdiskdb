#!/usr/bin/env node
// Step 10.4 check: the browser entry in a real browser. It bundles src/browser.ts
// for the browser (deno bundle --platform=browser, which fails on any Node-only
// import), serves it on a local page and opens the page in headless Chrome. The
// page connects with the plain ssdiskdb:// URI (HTTP on localhost by default),
// reads and writes (text, JSON, binary, hash, TTL), checks that gRPC is refused
// and reports back to this script.
//
//   node scripts/test-browser.mjs [path/to/ssdiskdb-server] [--chrome <exe>]
//   node scripts/test-browser.mjs --engine-url http://127.0.0.1:8971 --page-port 18090 [--chrome <exe>]
//
// The second form uses an engine that is already running (for example in
// Docker): it must use the sample config conformance/corpus/sqlite/v0.5-config.sqlite
// (server ID app-a and its test key) and allow the page's origin with
// --cors-origins http://127.0.0.1:<page-port>.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const sdkDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(sdkDir, "..");
const isWin = process.platform === "win32";
const args = process.argv.slice(2);
const option = (name) => { const at = args.indexOf(name); return at >= 0 ? args.splice(at, 2)[1] : undefined; };
const engineUrl = option("--engine-url");
const pagePortOption = option("--page-port");
const chrome = option("--chrome") ?? process.env.CHROME_PATH ?? findChrome();
const KEY = "ssdb_corpus_app_a_0000000000000001";

function fail(message) {
  console.error(`test-browser: ${message}`);
  process.exit(2);
}
function findChrome() {
  const candidates = isWin
    ? [`${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env["PROGRAMFILES(X86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
       `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`]
    : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
       "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return candidates.find((file) => file && existsSync(file));
}
if (!chrome) fail("no Chrome or Chromium found: pass --chrome <exe> or set CHROME_PATH");

const work = mkdtempSync(join(tmpdir(), "ssdb-browser-"));
const bundle = join(work, "ssdiskdb.browser.js");
const built = spawnSync("deno", ["bundle", "--platform=browser", `--config=${join(sdkDir, "deno.json")}`, "--no-lock",
  "-o", bundle, join(sdkDir, "src", "browser.ts")], { cwd: sdkDir, encoding: "utf8", shell: false });
if (built.status !== 0) fail(`deno bundle --platform=browser failed:\n${built.stderr || built.stdout || built.error?.message}`);
const code = readFileSync(bundle, "utf8");
if (/grpc-js|node:http2|proto-loader/.test(code)) fail("the browser bundle contains gRPC code");
console.log(`browser bundle: ${(code.length / 1024).toFixed(1)} KiB, no gRPC code`);

// The page reports here when it is done.
let report;
const done = new Promise((r) => { report = r; });
let config;
const page = `<!doctype html><meta charset="utf-8"><title>ssdiskdb browser test</title>
<script type="module">
const out = [];
const check = async (name, fn) => {
  try { const detail = await fn(); out.push({ name, ok: true, detail: detail === undefined ? "" : String(detail) }); }
  catch (error) { out.push({ name, ok: false, detail: String(error?.message ?? error) }); }
};
const expect = (actual, wanted) => { if (JSON.stringify(actual) !== JSON.stringify(wanted)) throw new Error("got " + JSON.stringify(actual) + ", wanted " + JSON.stringify(wanted)); };
try {
  const { uri } = await (await fetch("/config")).json();
  const sdk = await import("./ssdiskdb.browser.js");
  let db;
  await check("no Buffer in this page", () => expect(typeof globalThis.Buffer, "undefined"));
  await check("plain URI defaults to http on localhost", () => expect(sdk.parseConnectionString(uri).remoteUrl.startsWith("http://"), true));
  await check("type grpc is refused", async () => {
    try { await sdk.connect(uri, { type: "grpc" }); } catch (e) { if (/Browsers cannot open gRPC/.test(e.message)) return "refused"; throw e; }
    throw new Error("connected over gRPC");
  });
  await check("connect (default type)", async () => { db = await sdk.connect(uri); return db.constructor.name; });
  const p = "e2e:browser:";
  await check("set and get text", async () => { await db.set(p + "s", "hello"); expect(await db.get(p + "s"), "hello"); });
  await check("JSON value", async () => { await db.set(p + "j", { n: 1, list: [1, "a"] }); expect(await db.get(p + "j"), { n: 1, list: [1, "a"] }); });
  await check("binary value is a Uint8Array", async () => {
    await db.set(p + "b", new Uint8Array([0, 1, 255]));
    const back = await db.get(p + "b");
    if (!(back instanceof Uint8Array)) throw new Error("got " + Object.prototype.toString.call(back));
    expect(Array.from(back), [0, 1, 255]);
  });
  await check("hash", async () => { await db.hset(p + "h", "role", "admin"); expect(await db.hget(p + "h", "role"), "admin"); });
  await check("ttl", async () => { await db.set(p + "t", "v", { ttl: 60000 }); const ms = await db.pttl(p + "t"); if (!(ms > 0 && ms <= 60000)) throw new Error("pttl " + ms); });
  await check("explicit type http", async () => { const other = await sdk.connect(uri, { type: "http" }); try { expect(await other.get(p + "s"), "hello"); } finally { await other.close(); } });
  await check("cleanup", async () => { for (const k of ["s", "j", "b", "h", "t"]) await db.del(p + k); expect(await db.get(p + "s"), undefined); });
  await db?.close();
} catch (error) {
  out.push({ name: "page", ok: false, detail: String(error?.stack ?? error) });
}
await fetch("/report", { method: "POST", body: JSON.stringify(out) });
document.body.textContent = "done";
</script>`;
const pages = createServer((req, res) => {
  if (req.url === "/") { res.setHeader("content-type", "text/html"); res.end(page); return; }
  if (req.url === "/ssdiskdb.browser.js") { res.setHeader("content-type", "text/javascript"); res.end(code); return; }
  if (req.url === "/config") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(config)); return; }
  if (req.url === "/report" && req.method === "POST") {
    let body = ""; req.on("data", (c) => { body += c; }); req.on("end", () => { res.end("ok"); report(JSON.parse(body)); });
    return;
  }
  res.statusCode = 404; res.end();
});
await new Promise((r) => pages.listen(Number(pagePortOption ?? 0), "127.0.0.1", r));
const pagePort = pages.address().port;
const origin = `http://127.0.0.1:${pagePort}`;

let server, folder, browser, exitCode = 1;
try {
  let httpBase = engineUrl;
  if (!httpBase) {
    const exe = resolve(args[0] ?? join(root, "engine", "target", "debug", isWin ? "ssdiskdb-server.exe" : "ssdiskdb-server"));
    if (!existsSync(exe)) fail(`${exe} not found: build the engine or pass its path (or --engine-url)`);
    folder = mkdtempSync(join(tmpdir(), "ssdb-browser-engine-"));
    copyFileSync(join(root, "conformance", "corpus", "sqlite", "v0.5-config.sqlite"), join(folder, "ssdiskdb-config.sqlite"));
    server = spawn(exe, ["--path", folder, "--host", "127.0.0.1", "--port", "0", "--grpc-port", "0", "--admin-port", "0", "--cors-origins", origin],
      { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, NO_COLOR: "1" } });
    const first = await new Promise((r, reject) => {
      createInterface({ input: server.stdout }).once("line", r);
      server.once("exit", (c) => reject(new Error(`ssdiskdb-server exited (${c})`)));
      setTimeout(() => reject(new Error("ssdiskdb-server printed nothing within 30 s")), 30_000);
    });
    server.stdout.resume();
    const port = /address=127\.0\.0\.1:(\d+)/.exec(first)?.[1];
    if (!port) throw new Error(`could not read the HTTP port from: ${first}`);
    httpBase = `http://127.0.0.1:${port}`;
  }
  const { host } = new URL(httpBase);
  config = { uri: `ssdiskdb://${KEY}@${host}/app-a` };
  console.log(`page ${origin}, engine ${httpBase}, browser ${chrome}`);

  browser = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${join(work, "profile")}`, `${origin}/`], { stdio: "ignore" });
  const results = await Promise.race([done, new Promise((_, reject) => setTimeout(() => reject(new Error("the page did not report within 60 s")), 60_000))]);
  for (const r of results) console.log(`  ${r.ok ? "PASS" : "FAIL"} ${r.name}${r.detail ? `  — ${r.detail}` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`browser: ${results.length - failed} passed, ${failed} failed`);
  exitCode = failed || results.length < 10 ? 1 : 0;
} catch (error) {
  console.error(`test-browser: ${error.message}`);
} finally {
  if (browser && browser.exitCode === null) {
    if (isWin) spawnSync("taskkill", ["/PID", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
    else browser.kill();
  }
  if (server) { server.kill(); await new Promise((r) => (server.exitCode !== null ? r() : server.once("exit", r))); }
  pages.close();
  for (const dir of [work, folder]) if (dir) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
process.exit(exitCode);
