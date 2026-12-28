// Runs the Python and JavaScript programs of the website's AI section
// (content/ai in a checkout of ssdiskdb/website) with the 1.0 engine: they use
// queues, topics and locks, which 0.5 does not have. With --frameworks also those
// of content/ai here; check-examples.mjs runs its other programs. A following ```text output
// block must equal what the program prints; programs in one <Tabs> share it.
//
//   ```python runnable    needs only the SSDiskDB client
//   ```python framework   also needs an AI framework, so it runs only with --frameworks:
//                         SSDISKDB_AI_PYTHON  a Python that has the frameworks (without them: grpcio and protobuf)
//                         SSDISKDB_AI_NODE    a folder with node_modules that has them
//
//   (cd ../node-sdk && npm run build)
//   node scripts/check-ai-examples.mjs [--frameworks] [part of a file name]
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { websiteFolder } from "../website.mjs";
import { docs, repo, startEngine } from "./engine.mjs";

const args = process.argv.slice(2);
const frameworks = args.includes("--frameworks");
const filter = args.find((arg) => !arg.startsWith("--")) ?? "";
const folders = [join(websiteFolder(), "content/ai"), ...(frameworks ? [join(docs, "content/ai")] : [])];
const client = pathToFileURL(join(repo, "node-sdk/dist/esm/index.js")).href;

const programs = [];
let skipped = 0;
const pages = folders.flatMap((folder) => readdirSync(folder, { recursive: true }).map((name) => join(folder, name).replaceAll("\\", "/")));
for (const file of pages) {
  if (!/\.mdx?$/.test(file) || !file.includes(filter)) continue;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  for (const block of text.matchAll(/^```(python|js) (runnable|framework)(?![\w-])[^\n]*\n([\s\S]*?)^```$/gm)) {
    if (block[2] === "framework" && !frameworks) { skipped++; continue; }
    if (block[2] === "runnable" && file.startsWith(docs.replaceAll("\\", "/") + "/")) continue;
    const after = text.slice(block.index + block[0].length).split(/^## /m)[0];
    const expected = after.match(/^```text output\n([\s\S]*?)^```$/m)?.[1].trim();
    const line = text.slice(0, block.index).split("\n").length;
    programs.push({ where: `${file}:${line}`, language: block[1], code: block[3], expected });
  }
}

function run({ language, code }, engine) {
  const dir = mkdtempSync(join(frameworks && language === "js" ? process.env.SSDISKDB_AI_NODE ?? tmpdir() : tmpdir(), "ssdiskdb-ai-"));
  const name = language === "js" ? "example.mjs" : "example.py";
  writeFileSync(join(dir, name), language === "js" ? code.replaceAll('from "@manojgowdain/ssdiskdb"', `from "${client}"`) : code);
  const command = language === "js" ? process.execPath : process.env.SSDISKDB_AI_PYTHON || "python";
  const env = { ...process.env, SSDISKDB_URL: engine.url, REDIS_URL: engine.redisUrl, PYTHONPATH: join(repo, "python-sdk/src"), PYTHONIOENCODING: "utf-8", PYTHONWARNINGS: "ignore" };
  return new Promise((resolve) => {
    let output = "", errors = "";
    const child = spawn(command, [name], { cwd: dir, env, timeout: 60_000 });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { errors += chunk; });
    child.on("error", (error) => resolve({ status: -1, output, errors: String(error) }));
    child.on("close", (status) => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      resolve({ status, output: output.replace(/\r\n/g, "\n").trim(), errors });
    });
  });
}

const queue = [...programs];
let failed = 0;
// Each program has its own folder and its own engine, so a few can run at once.
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let program; (program = queue.shift());) {
    const engine = await startEngine();
    const result = await run(program, engine);
    await engine.stop();
    if (result.status === 0 && (program.expected === undefined || result.output === program.expected)) continue;
    failed++;
    console.log(`FAIL ${program.where} (${program.language})\n--- expected\n${program.expected ?? "(any output)"}\n--- printed (exit ${result.status})\n${result.output}\n${result.errors.slice(-2500)}`);
  }
}));
console.log(`check-ai-examples: ${programs.length} programs ran, ${failed} failed${skipped ? `; ${skipped} need --frameworks` : ""}`);
process.exit(failed || !programs.length ? 1 : 0);
