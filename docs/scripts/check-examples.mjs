// Runs every ```js runnable code block in the blog and content/how-to/ against the SDK build and
// checks its output against the ```text block that follows it (if any), so
// articles never show invented output.
//
//   (cd ../legacy/node-0.x && npm run build) && node scripts/check-examples.mjs [file-filter]
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sdk = join(root, "..", "legacy", "node-0.x");
const sdkEntry = pathToFileURL(join(sdk, "dist", "esm", "core", "index.js")).href;
const requireFromSdk = createRequire(join(sdk, "package.json"));
const filter = process.argv[2];

const blocks = [];
// The blog, and the how-to recipes in the documentation.
const sources = [["blog", "blog"], ["content/how-to", join("content", "how-to")]]
  .flatMap(([label, dir]) => readdirSync(join(root, dir)).map((file) => ({ name: `${label}/${file}`, path: join(root, dir, file) })));
for (const { name, path } of sources.filter(({ name }) => /\.mdx?$/.test(name) && (!filter || name.includes(filter)))) {
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const fence = /```(\w+)([^\n]*)\n([\s\S]*?)```/g;
  const found = [...text.matchAll(fence)];
  found.forEach((match, index) => {
    if (match[1] !== "js" || !/\brunnable\b/.test(match[2])) return;
    const next = found[index + 1];
    const between = next ? text.slice(match.index + match[0].length, next.index) : "";
    const expected = next && next[1] === "text" && /\boutput\b/.test(next[2]) && between.trim().length < 200 ? next[3] : undefined;
    blocks.push({ file: name, code: match[3], expected });
  });
}

let failures = 0;
for (const block of blocks) {
  const dir = mkdtempSync(join(tmpdir(), "ssdiskdb-example-"));
  const code = block.code
    .replace(/from "@manojgowdain\/ssdiskdb"/g, `from "${sdkEntry}"`)
    .replace(/from "redis"/g, `from "${pathToFileURL(requireFromSdk.resolve("redis")).href}"`);
  writeFileSync(join(dir, "example.mjs"), code);
  const result = spawnSync(process.execPath, ["example.mjs"], { cwd: dir, encoding: "utf8", timeout: 60_000 });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const output = result.stdout.replace(/\r\n/g, "\n").trim();
  const ok = result.status === 0 && (block.expected === undefined || output === block.expected.trim());
  if (!ok) {
    failures++;
    console.log(`FAIL ${block.file}\n--- code\n${block.code}\n--- expected\n${block.expected ?? "(no output check)"}\n--- actual (exit ${result.status})\n${output}\n${result.stderr}`);
  }
}
console.log(`check-examples: ${blocks.length} runnable examples, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
