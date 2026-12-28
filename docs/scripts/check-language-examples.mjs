// Checks the Python and Go examples of the website (a checkout of ssdiskdb/website).
//
// A code block is checked when its info string contains `runnable` or `snippet`:
//
//   ```python runnable          a whole program
//   ```go runnable              a whole program (package main)
//   ```python snippet           statements that use a connected client `db`
//   ```go snippet               the body of func run(ctx context.Context, db *ssdiskdb.Client) error;
//                               it may `return err`, and must use what it declares
//
// Each program connects with the placeholder address
// "ssdiskdb://<api-key>@localhost:8972/my-app", which is replaced by a real one.
// A following ```text output block, if any, must equal what the program prints.
// Every program runs in a freshly emptied namespace.
//
//   (cd ../legacy/node-0.x && npm run build)
//   node scripts/check-language-examples.mjs                 # runs the Python examples
//   node scripts/check-language-examples.mjs --go-out <dir>  # also writes each Go example
//                                                            # to <dir>/exNNN/main.go
//   node scripts/check-language-examples.mjs --run-go <dir>  # runs those Go programs
//                                                            # (needs go; used in CI)
import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { websiteFolder } from "../website.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const website = websiteFolder();
const cli = join(repo, "legacy", "node-0.x", "dist", "cjs", "cli", "index.js");
const PLACEHOLDER = "ssdiskdb://<api-key>@localhost:8972/my-app";
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const goOut = flag("--go-out");
const runGo = flag("--run-go");
const filter = args.find((a, i) => !a.startsWith("--") && !["--go-out", "--run-go"].includes(args[i - 1]));

function pages(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? pages(path) : /\.mdx?$/.test(name) ? [path] : [];
  });
}

const PY_PRELUDE = `import json, time
from datetime import timedelta
import ssdiskdb
db = ssdiskdb.connect("${"ssdiskdb://<api-key>@localhost:8972/my-app"}")
`;
const GO_IMPORTS = ["context", "encoding/json", "errors", "fmt", "log", "os", "strings", "time"];
function wrap(lang, code) {
  if (lang === "python") return PY_PRELUDE + code;
  const body = code.split("\n").map((line) => line ? "\t" + line : line).join("\n");
  return `package main

import (
${GO_IMPORTS.map((name) => `\t"${name}"`).join("\n")}

\tssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

var (
\t_ = json.Marshal
\t_ = errors.Is
\t_ = fmt.Sprint
\t_ = os.Getenv
\t_ = strings.Contains
\t_ = time.Second
)

func run(ctx context.Context, db *ssdiskdb.Client) error {
${body}
\treturn nil
}

func main() {
\tctx := context.Background()
\tdb, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8972/my-app")
\tif err != nil {
\t\tlog.Fatal(err)
\t}
\tdefer db.Close()
\tif err := run(ctx, db); err != nil {
\t\tlog.Fatal(err)
\t}
}
`;
}

const blocks = [];
for (const file of [...pages(join(website, "content")), ...pages(join(website, "blog"))]) {
  if (filter && !file.replace(/\\/g, "/").includes(filter.replace(/\\/g, "/"))) continue;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  // Code fences inside <TabItem> may be indented; strip the common indent.
  const fence = /^([ \t]*)```(\w+)([^\n]*)\n([\s\S]*?)^\1```/gm;
  const found = [...text.matchAll(fence)];
  found.forEach((match, index) => {
    const [, indent, lang, info, body] = match;
    if (!["python", "go"].includes(lang) || !/\b(runnable|snippet)\b/.test(info)) return;
    if (lang === "python" && /[\\/]content[\\/]ai[\\/]/.test(file)) return; // check-ai-examples.mjs runs these with the 1.0 engine
    const raw = body.split("\n").map((line) => line.startsWith(indent) ? line.slice(indent.length) : line).join("\n");
    const code = /\bsnippet\b/.test(info) ? wrap(lang, raw) : raw;
    const next = found[index + 1];
    const between = next ? text.slice(match.index + match[0].length, next.index) : "";
    const expected = next && next[2] === "text" && /\boutput\b/.test(next[3]) && between.trim().length < 300
      ? next[4].split("\n").map((l) => l.startsWith(next[1]) ? l.slice(next[1].length) : l).join("\n").trim()
      : undefined;
    const line = text.slice(0, match.index).split("\n").length;
    blocks.push({ file: relative(website, file).replace(/\\/g, "/"), line, lang, code, expected });
  });
}

const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), "ssdiskdb-docs-"));
  const db = join(dir, "db");
  const key = "docs-example-key";
  spawnSync(process.execPath, [cli, "server", "add", "my-app", key, "--path", db], { stdio: "ignore" });
  const port = await freePort();
  const grpcPort = await freePort();
  const child = spawn(process.execPath, [cli, "start", "--path", db, "--port", String(port), "--grpc-port", String(grpcPort)], { stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  const url = `ssdiskdb://${key}@127.0.0.1:${grpcPort}/my-app`;
  // The placeholder becomes a working address; any other localhost:8972 or :8971 (a wrong key, say) reaches this server too.
  const address = (code) => code.replaceAll(PLACEHOLDER, url).replaceAll("localhost:8972", `127.0.0.1:${grpcPort}`).replaceAll("localhost:8971", `127.0.0.1:${port}`);
  const flushOnce = () => fetch(`http://127.0.0.1:${port}/v1/flush`, { method: "POST", headers: { authorization: "Basic " + Buffer.from(`my-app:${key}`).toString("base64"), "content-type": "application/json" }, body: "[]" });
  // An example can outlast the keep-alive of the last connection; flushing again on a new one is harmless.
  const flush = () => flushOnce().catch(flushOnce);
  return { url, address, flush, stop: () => { child.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
}

function report(block, result) {
  const output = (result.stdout ?? "").replace(/\r\n/g, "\n").trim();
  const ok = result.status === 0 && (block.expected === undefined || output === block.expected);
  if (!ok) console.log(`FAIL ${block.file}:${block.line} (${block.lang})\n--- code\n${block.code}\n--- expected\n${block.expected ?? "(no output check)"}\n--- actual (exit ${result.status})\n${output}\n${result.stderr ?? ""}`);
  return ok;
}

const python = blocks.filter((b) => b.lang === "python");
const go = blocks.filter((b) => b.lang === "go");
let failures = 0;

if (goOut) {
  rmSync(goOut, { recursive: true, force: true });
  go.forEach((block, i) => {
    const dir = join(goOut, `ex${String(i).padStart(3, "0")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.go"), `// Code generated from docs/${block.file}:${block.line}. DO NOT EDIT.\n\n${block.code.replaceAll(PLACEHOLDER, "ssdiskdb://placeholder@localhost:8972/my-app")}`);
    writeFileSync(join(dir, "expected.txt"), block.expected ?? "");
    writeFileSync(join(dir, "source.txt"), `${block.file}:${block.line}`);
  });
  console.log(`check-language-examples: wrote ${go.length} Go examples to ${goOut}`);
}

const needsServer = (!runGo && python.length > 0) || runGo;
const server = needsServer ? await startServer() : undefined;
try {
  if (!runGo) {
    for (const block of python) {
      await server.flush();
      const result = spawnSync("python", ["-c", server.address(block.code)], {
        encoding: "utf8", timeout: 60_000, env: { ...process.env, PYTHONPATH: join(repo, "python-sdk", "src") }
      });
      if (!report(block, result)) failures++;
    }
    console.log(`check-language-examples: ${python.length} Python examples, ${failures} failed`);
  } else {
    const dirs = readdirSync(runGo).filter((d) => d.startsWith("ex")).sort();
    for (const d of dirs) {
      await server.flush();
      const dir = join(runGo, d);
      const source = server.address(readFileSync(join(dir, "main.go"), "utf8").replaceAll("ssdiskdb://placeholder@localhost:8972/my-app", PLACEHOLDER));
      writeFileSync(join(dir, "main.go"), source);
      const expected = readFileSync(join(dir, "expected.txt"), "utf8");
      const block = { file: readFileSync(join(dir, "source.txt"), "utf8"), line: "", lang: "go", code: source, expected: expected || undefined };
      const result = spawnSync("go", ["run", "."], { cwd: dir, encoding: "utf8", timeout: 120_000 });
      if (!report(block, result)) failures++;
    }
    console.log(`check-language-examples: ${dirs.length} Go examples, ${failures} failed`);
  }
} finally {
  server?.stop();
}
process.exit(failures > 0 ? 1 : 0);
