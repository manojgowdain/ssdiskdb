// Runs the programs in content/ and compares what they print with the
// ```text output block below them, so the docs never show invented output.
//
//   ```js runnable   with the 1.0 client, against the real engine
//   ```js legacy     with the 0.5 package, which has the embedded database
//   ```js migrate    the 0.5 to 1.0 move: 0.5 runs it, then 1.0 reads the data
//
//   (cd ../node-sdk && npm run build); (cd ../legacy/node-0.x && npm run build)
//   node scripts/check-examples.mjs [part of a file name]
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { docs, repo, startEngine } from "./engine.mjs";

const url = (path) => pathToFileURL(join(repo, path)).href;
const packages = { runnable: url("node-sdk/dist/esm/index.js"), legacy: url("legacy/node-0.x/dist/esm/core/index.js") };
packages.migrate = packages.legacy;
const filter = process.argv[2] ?? "";

const examples = [];
for (const file of readdirSync(join(docs, "content"), { recursive: true }).map((name) => name.replaceAll("\\", "/"))) {
  if (!/\.mdx?$/.test(file) || !file.includes(filter)) continue;
  const text = readFileSync(join(docs, "content", file), "utf8").replace(/\r\n/g, "\n");
  const blocks = [...text.matchAll(/^```(\w*)([^\n]*)\n([\s\S]*?)^```$/gm)];
  blocks.forEach((block, index) => {
    const kind = block[2].match(/^ (runnable|legacy|migrate)\b/)?.[1];
    if (block[1] !== "js" || !kind) return;
    const next = blocks[index + 1];
    examples.push({ file, kind, code: block[3], expected: next?.[1] === "text" && /\boutput\b/.test(next[2]) ? next[3].trim() : undefined });
  });
}

function run(dir, code, kind, env = {}) {
  writeFileSync(join(dir, "example.mjs"), code.replaceAll('from "@manojgowdain/ssdiskdb"', `from "${packages[kind]}"`));
  return new Promise((resolve) => {
    let output = "", errors = "";
    const child = spawn(process.execPath, ["example.mjs"], { cwd: dir, env: { ...process.env, ...env }, timeout: 30_000 });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { errors += chunk; });
    child.on("close", (status) => resolve({ status, errors, output: output.replace(/\r\n/g, "\n").trim() }));
  });
}

async function migrate(dir, code) {
  const seed = `import SSDiskDB from "@manojgowdain/ssdiskdb"; const db = new SSDiskDB("./data-copy");
    await db.set("user:1", { name: "Asha" }, { ttl: 600_000 }); await db.hset("h", "f", 1); await db.zset("z", "m", 2); await db.rpush("l", ["a", "b"]);
    await db.sadd("s", ["x"]); await db.xadd("x", { a: "1" }); await db.jsonset("j", { a: 1 }); await db.close();`;
  const first = await run(dir, seed, "legacy");
  if (first.status !== 0) return first;
  const moved = await run(dir, code.replaceAll("my-app", "app-a"), "legacy"); // the engine helper's server ID
  if (moved.status !== 0) return moved;
  const engine = await startEngine(join(dir, "data-copy"));
  const check = `import { connect } from "@manojgowdain/ssdiskdb"; const db = await connect(process.env.SSDISKDB_URL);
    const seen = [(await db.get("user:1")).name, (await db.ttl("user:1")) > 0, await db.hget("h", "f"), await db.zget("z", "m"), await db.lrange("l", 0, -1), await db.smembers("s"), (await db.xrange("x", "-", "+")).length, await db.jsonget("j")];
    console.log(JSON.stringify(seen)); await db.close();`;
  const read = await run(dir, check, "runnable", { SSDISKDB_URL: engine.url });
  await engine.stop();
  const right = '["Asha",true,1,2,["a","b"],["x"],1,{"a":1}]';
  return { ...read, output: moved.output, status: read.status === 0 && read.output === right ? 0 : 1, errors: `${read.errors}\n1.0 read ${read.output}\nexpected ${right}` };
}

const results = [];
const queue = [...examples];
// Each program has its own folder and its own engine, so a few can run at once.
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let example; (example = queue.shift());) {
    const dir = mkdtempSync(join(tmpdir(), "ssdiskdb-example-"));
    const engine = example.kind === "runnable" ? await startEngine() : undefined;
    const result = example.kind === "migrate" ? await migrate(dir, example.code) : await run(dir, example.code, example.kind, engine && { SSDISKDB_URL: engine.url });
    await engine?.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    results.push({ ...example, ...result, ok: result.status === 0 && (example.expected === undefined || result.output === example.expected) });
  }
}));
const failed = results.filter((result) => !result.ok);
for (const { file, code, expected, output, errors, status } of failed) {
  console.log(`FAIL ${file}\n--- code\n${code}--- expected\n${expected ?? "(any output)"}\n--- printed (exit ${status})\n${output}\n${errors}`);
}
console.log(`check-examples: ${results.length} programs ran, ${failed.length} failed`);
process.exit(failed.length || !results.length ? 1 : 0);
