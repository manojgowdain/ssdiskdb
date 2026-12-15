// Runs under Bun and Deno in CI (job "Bun and Deno clients"): the programs on
// ssdiskdb.js.org/bun/ and /deno/, against a real server. Usage: <runtime> client.ts <url>
import { connect } from "../../mod.ts";

// deno-lint-ignore no-explicit-any
const runtime: any = globalThis;
const url: string = runtime.Deno ? runtime.Deno.args[0] : runtime.process.argv[2];

const db = await connect(url);

// Expires after 30 minutes
await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 });
const name = (await db.get("user:1")).name;
const views = await db.incr("views");
const ttl = await db.ttl("user:1");
await db.close();

if (name !== "Asha" || typeof views !== "number" || !(ttl > 0)) {
  throw new Error(`unexpected answers: ${JSON.stringify({ name, views, ttl })}`);
}
console.log(name);
console.log(views);
