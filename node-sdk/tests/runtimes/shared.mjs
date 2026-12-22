// The runtime-agnostic feature suite (test/shared/suite.mjs) through the 1.0
// client, on Node, Bun or Deno. scripts/test-runtimes.mjs starts the Rust
// server and runs this once per runtime:
//   <runtime> shared.mjs <client-module-url> <name>[:<type>]=<uri> [...]
// where <type> (grpc, http or https) is passed as connect(uri, { type }).
import { run, cleanup, summarize } from "../../../test/shared/suite.mjs";

// deno-lint-ignore no-explicit-any
const g = /** @type {any} */ (globalThis);
const args = g.Deno ? g.Deno.args : g.process.argv.slice(2);
const runtime = g.Deno ? `deno ${g.Deno.version.deno}` : g.Bun ? `bun ${g.Bun.version}` : `node ${g.process.version}`;
const [moduleUrl, ...targets] = args;
const sdk = await import(moduleUrl);

let failures = 0;
for (const target of targets) {
  const at = target.indexOf("=");
  const [name, type] = target.slice(0, at).split(":"), uri = target.slice(at + 1);
  const prefix = `e2e:${name}:`;
  let db, results;
  try {
    db = await sdk.connect(uri, type ? { type } : undefined);
    results = await run(db, prefix);
    const left = await cleanup(db, prefix);
    results.push({ feature: "cleanup", ok: left.remaining === 0, detail: JSON.stringify(left) });
  } catch (error) {
    results = [{ feature: "connect", ok: false, detail: `${error.name}: ${error.message}` }];
  } finally {
    await db?.close().catch(() => {});
  }
  failures += summarize(`${name} (${sdk.redactConnectionString(uri)}${type ? `, type ${type}` : ""})`, results);
}
console.log(`${runtime}: ${failures} failing feature(s)`);
if (failures) g.Deno ? g.Deno.exit(1) : g.process.exit(1);
