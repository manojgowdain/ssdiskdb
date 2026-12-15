// Writes the API reference (content/api/*.mdx and the table in content/api/index.mdx).
//
// Every example in api-examples.mjs runs against a real server over HTTP, the
// Redis protocol, gRPC, HTTP RPC, the CLI and the Node.js and Python clients.
// The pages show the answers that came back, and the script fails if the
// transports disagree. Go examples are written to go-sdk/docs_examples_test.go,
// so that `go vet` compiles them.
//
//   (cd ../sdk && npm run build) && npm run api:reference
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect, promisify } from "node:util";
import { EXAMPLES, PAGES } from "./api-examples.mjs";

const run = promisify(execFile);
const docs = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(docs, "..");
const requireFromSdk = createRequire(join(repo, "sdk", "package.json"));
const { connect } = requireFromSdk("./dist/cjs/core/index.js");
const { DATA_OPERATIONS, getDataOperation } = requireFromSdk("./dist/cjs/core/operation-catalog.js");
const { OPERATION_DOCS } = requireFromSdk("./dist/cjs/core/operation-docs.js");
const { fromWire } = requireFromSdk("./dist/cjs/core/wire-json.js");
const { createClient } = requireFromSdk("redis");
const grpc = requireFromSdk("@grpc/grpc-js");
const protoLoader = requireFromSdk("@grpc/proto-loader");
const python = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");

const SERVER_ID = "my-app";
const API_KEY = "api-reference-key";

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
/** What a JSON transport can carry: a missing value is null. */
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value, (_key, entry) => entry === undefined ? null : entry));

// --- Run the examples --------------------------------------------------------

const dir = mkdtempSync(join(tmpdir(), "ssdiskdb-reference-"));
const db = await connect({ storagePath: dir });
const [port, grpcPort] = [await freePort(), await freePort()];
await db.startDashboard(port, undefined, "127.0.0.1");
await db.startGrpcServer({ port: grpcPort, host: "127.0.0.1" });
const respAddress = await db.startRespServer({ port: 0, host: "127.0.0.1" });
db.config.upsertServer(SERVER_ID, { apiKey: API_KEY });

const native = await connect(`ssdiskdb://${API_KEY}@127.0.0.1:${port}/${SERVER_ID}`);
const redis = createClient({ url: `redis://${SERVER_ID}:${API_KEY}@${respAddress}`, RESP: 2 });
await redis.connect();
const proto = grpc.loadPackageDefinition(protoLoader.loadSync(join(repo, "sdk", "proto", "ssdiskdb.proto"), { keepCase: true }));
const stub = new proto.ssdiskdb.v1.SSDiskDB(`127.0.0.1:${grpcPort}`, grpc.credentials.createInsecure());
const metadata = new grpc.Metadata();
metadata.set("authorization", `Bearer ${API_KEY}`);
metadata.set("x-ssdiskdb-server-id", SERVER_ID);

const basic = `Basic ${Buffer.from(`${SERVER_ID}:${API_KEY}`).toString("base64")}`;
async function http(path, init = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { Authorization: basic, "Content-Type": "application/json", ...init.headers } });
  const body = await response.json();
  assert.equal(response.status, 200, `${path}: ${JSON.stringify(body)}`);
  return body.result;
}
const post = (name, args) => http(`/v1/${name}`, { method: "POST", body: JSON.stringify(args) });
const rpc = async (name, args) => plain(fromWire(await http("/api/rpc", {
  method: "POST", body: JSON.stringify({ action: name, args }), headers: { "X-API-Key": API_KEY, "X-Server-Id": SERVER_ID }
})));
const call = (name, args) => new Promise((resolve, reject) => stub.Call({ method: name, args_json: JSON.stringify(args) }, metadata, (error, reply) => error ? reject(error) : resolve(reply.result_json)));

/** The GET form, for operations that only read and take simple arguments. */
function getPath(name, args) {
  if (!getDataOperation(name).readOnly) return undefined;
  const last = args.at(-1);
  const options = last && typeof last === "object" && !Array.isArray(last) ? last : undefined;
  const segments = options ? args.slice(0, -1) : args;
  if (name === "xread" || segments.some((value) => typeof value === "object")) return undefined;
  const query = options ? `?${Object.entries(options).map(([key, value]) => `${key}=${value}`).join("&")}` : "";
  return `/v1/${[name, ...segments.map((value) => encodeURIComponent(String(value)).replace(/%3A/g, ":"))].join("/")}${query}`;
}

/** A reply the way redis-cli prints it. */
function reply(value, indent = "") {
  if (value === null) return "(nil)";
  if (typeof value === "number") return `(integer) ${value}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return "(empty array)";
    return value.map((item, index) => {
      const label = `${index + 1}) `;
      return `${index ? indent : ""}${label}${reply(item, indent + " ".repeat(label.length))}`;
    }).join("\n");
  }
  return value === "OK" ? "OK" : JSON.stringify(String(value));
}

const results = {};
for (const { name } of DATA_OPERATIONS) {
  const example = EXAMPLES[name];
  assert.ok(example, `${name} has no example in api-examples.mjs`);
  const reset = async (target = native) => {
    await target.flush();
    for (const [operation, ...args] of example.setup ?? []) await target[operation](...args);
  };
  const loose = example.varies || example.show !== undefined;
  const same = (actual, how) => loose || assert.deepEqual(actual, results[name].json, `${name}: ${how} answers differently from HTTP`);

  await reset();
  const json = await post(name, example.args);
  results[name] = { json: example.show ?? json };
  const path = getPath(name, example.args);
  if (path) {
    await reset();
    same(await http(path), "GET");
    results[name].get = path;
  }
  await reset();
  const value = await native[name](...example.args);
  same(plain(value), "the Node.js client");
  results[name].node = example.show ?? value;
  await reset();
  same(await rpc(name, example.args), "HTTP RPC");
  await reset();
  const resultJson = await call(name, example.args);
  same(plain(fromWire(JSON.parse(resultJson))), "gRPC");
  results[name].grpc = example.show === undefined ? resultJson : JSON.stringify(example.show);
  if (example.redis) {
    await reset();
    const answer = await redis.sendCommand(example.redis);
    results[name].redis = reply(example.show ?? answer);
  }
  await reset();
  const { stdout } = await run(process.execPath, [join(repo, "sdk/dist/cjs/cli/index.js"), "db", "call", name, JSON.stringify(example.args), "--remote", `http://127.0.0.1:${port}`, "--apiKey", API_KEY, "--serverId", SERVER_ID, "--yes"]);
  results[name].cli = example.show === undefined ? stdout.trim() : String(example.show);
}

await db.flushall();
const job = join(dir, "job.json");
writeFileSync(job, JSON.stringify(Object.entries(EXAMPLES).map(([name, { setup = [], python: code }]) => ({ name, setup, code }))));
const { stdout } = await run(python, ["-c", `
import json, sys
sys.stdout.reconfigure(encoding="utf-8")
import ssdiskdb
db = ssdiskdb.connect(sys.argv[2])
out = {}
for item in json.load(open(sys.argv[1], encoding="utf-8")):
    db.flush()
    for name, *args in item["setup"]:
        db.execute(name, *args)
    out[item["name"]] = repr(eval(item["code"]))
print(json.dumps(out))
`, job, `ssdiskdb://${API_KEY}@127.0.0.1:${port}/${SERVER_ID}`], { env: { ...process.env, PYTHONPATH: join(repo, "python-sdk", "src") } });
for (const [name, text] of Object.entries(JSON.parse(stdout))) results[name].python = EXAMPLES[name].show === undefined ? text : String(EXAMPLES[name].show);

redis.destroy();
stub.close();
await native.close();
await db.close();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

// --- Write the pages ---------------------------------------------------------

const fence = (language, code, title) => `\`\`\`${language}${title ? ` title="${title}"` : ""}\n${code}\n\`\`\``;
// .mdx: braces and angle brackets in prose would be JSX.
const prose = (text) => text.replace(/[{}<>*]/g, "\\$&");
const shell = (value) => `'${JSON.stringify(value)}'`;
const js = (value) => inspect(value, { depth: 8, breakLength: 100, compact: 4 });
/** An argument as JavaScript source: JSON with plain property names where they are valid. */
const source = (value) => value === undefined ? "undefined" : JSON.stringify(value, null, 1).replace(/\n\s*/g, " ").replace(/"([A-Za-z_$][\w$]*)":/g, "$1:").replace(/\[ /g, "[").replace(/ \]/g, "]");
const word = (text) => /^[\w:.+(*$-]+$/.test(text) ? text : /"/.test(text) ? `'${text}'` : `"${text}"`;
const url = "http://localhost:8971";

function examples(name) {
  const { args, redis: command, redisNote, python: pythonCode, go } = EXAMPLES[name];
  const result = results[name];
  const varies = EXAMPLES[name].varies;
  const answer = (language, text) => varies ? "" : `\n\n${fence(language, text, "Answer")}`;
  const quoted = /[()?&$%]/.test(result.get ?? "") ? `'${url}${result.get}'` : `${url}${result.get}`;
  const counters = varies ? `The answer is an object with these counters: ${Object.keys(result.json).map((key) => `\`${key}\``).join(", ")}.` : "";
  const tabs = [
    ["http", "HTTP", `${fence("bash", `curl -u "$SERVER_ID:$API_KEY" ${url}/v1/${name} -d ${shell(args)}${result.get ? `\n\n# The same as a GET\ncurl -u "$SERVER_ID:$API_KEY" ${quoted}` : ""}`)}${answer("json", JSON.stringify({ result: result.json }))}`],
    ["node", "Node.js", `${fence("js", `await db.${name}(${args.map(source).join(", ")});`)}${answer("js", js(result.node))}`],
    ["python", "Python", `${fence("python", pythonCode)}${answer("python", result.python ?? "")}`],
    ["go", "Go", fence("go", go)],
    ["redis", "Redis", command ? `${fence("text", command.map(word).join(" "))}\n\n${fence("text", result.redis, "Answer")}` : redisNote],
    ["grpc", "gRPC", `${fence("bash", `grpcurl -plaintext -proto ssdiskdb.proto \\\n  -H "authorization: Bearer $API_KEY" -H "x-ssdiskdb-server-id: $SERVER_ID" \\\n  -d ${shell({ method: name, args_json: JSON.stringify(args) })} \\\n  localhost:8972 ssdiskdb.v1.SSDiskDB/Call`)}${varies ? "" : `\n\n${fence("json", result.grpc, "result_json")}`}`],
    ["rpc", "HTTP RPC", `${fence("bash", `curl ${url}/api/rpc \\\n  -H "X-API-Key: $API_KEY" -H "X-Server-Id: $SERVER_ID" -H "Content-Type: application/json" \\\n  -d ${shell({ action: name, args })}`)}${answer("json", JSON.stringify({ result: result.json }))}`],
    ["cli", "CLI", `${fence("bash", `ssdiskdb db call ${name}${args.length ? ` ${shell(args)}` : ""}${getDataOperation(name).requiresConfirmation ? " --yes" : ""}`)}${answer("text", result.cli)}`]
  ];
  return `${counters ? `${counters}\n\n` : ""}<Tabs groupId="language" queryString="lang">\n${tabs.map(([value, label, body]) => `<TabItem value="${value}" label="${label}">\n\n${body}\n\n</TabItem>`).join("\n")}\n</Tabs>`;
}

function operation(name) {
  const { params, summary, returns } = OPERATION_DOCS[name];
  return `## ${name} {#${name}}

\`${name}(${params})\`

${prose(summary)}

**Answers:** ${prose(returns)}

${EXAMPLES[name].note ? `${EXAMPLES[name].note}\n\n` : ""}${examples(name)}
`;
}

const serverRoutes = `## Health and metrics {#health}

Two plain HTTP routes serve monitoring tools.

${fence("bash", `curl ${url}/health`)}

${fence("json", '{"status":"ok","service":"ssdiskdb"}', "Answer")}

\`GET /health\` needs no sign-in and says whether the server is up. \`GET /metrics\` answers in the Prometheus text format; see [Monitoring](/monitoring/) for the metrics and who may read them.

## Maintenance {#maintenance}

Backups, compaction, integrity checks and restores are not data operations, so a server ID cannot call them. Use the [dashboard](/dashboard/), the [command line](/cli/) or the [Node.js API](/sdks/nodejs/) on the machine that has the data.
`;

const out = join(docs, "content", "api");
mkdirSync(out, { recursive: true });
PAGES.forEach((page, index) => {
  const keywords = [...page.ops.slice(0, 4).map((name) => `SSDiskDB ${name}`), `${page.label} API`, `${page.label.toLowerCase()} over HTTP`];
  writeFileSync(join(out, `${page.file}.mdx`), `---
title: "${page.title}"
description: "${page.description}"
keywords: ${JSON.stringify(keywords)}
slug: /api/${page.file}/
sidebar_label: "${page.label}"
sidebar_position: ${index + 2}
---

{/* Written by scripts/generate-api-reference.mjs. Change scripts/api-examples.mjs or sdk/core/operation-docs.ts instead. */}

import Tabs from "@theme/Tabs";
import TabItem from "@theme/TabItem";

${page.intro} For when and why to use them, read the [guide](${page.guide}).

Every answer on this page came from a running server. How to connect and sign in is on the [API overview](/api/).

${page.ops.map(operation).join("\n")}${page.file === "server" ? `\n${serverRoutes}` : ""}`);
});

const index = join(out, "index.mdx");
const marks = ["{/* operations:start */}", "{/* operations:end */}"];
const text = readFileSync(index, "utf8").replace(/\r\n/g, "\n");
const [start, end] = marks.map((mark) => text.indexOf(mark));
assert.ok(start >= 0 && end > start, "content/api/index.mdx has lost its operations:start and operations:end marks");
const table = PAGES.map((page) => `### [${page.label}](/api/${page.file}/) {#${page.file}}

| Operation | What it does |
| --- | --- |
${page.ops.map((name) => `| [\`${name}\`](/api/${page.file}/#${name}) | ${prose(OPERATION_DOCS[name].summary.replace(/\|/g, "\\|").split(/(?<=\.) /)[0])} |`).join("\n")}
`).join("\n");
writeFileSync(index, `${text.slice(0, start)}${marks[0]}\n\n${table}\n${text.slice(end)}`);

const goBlocks = Object.entries(EXAMPLES).map(([name, { go }]) => {
  const names = go.split(":=")[0].split(",").map((part) => part.trim());
  return `\t{ // ${name}\n${go.split("\n").map((line) => `\t\t${line}`).join("\n")}\n\t\t${names.map(() => "_").join(", ")} = ${names.join(", ")}\n\t}`;
});
writeFileSync(join(repo, "go-sdk", "docs_examples_test.go"), `// Code generated by docs/scripts/generate-api-reference.mjs. DO NOT EDIT.

package ssdiskdb_test

import (
	"context"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

// docsExamples holds the Go examples of the documentation, so that they compile.
func docsExamples(ctx context.Context, db *ssdiskdb.Client) {
${goBlocks.join("\n")}
}

var _ = docsExamples
`);
console.log(`api-reference: ${Object.keys(results).length} operations on ${PAGES.length} pages`);
process.exit(0);
