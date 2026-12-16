// deno run --allow-net --allow-env --allow-read=.. --allow-write=../results --env-file=../.env run.ts
//   (or through conformance/run.mjs, which sets the variables)
import { connect } from "jsr:@manojgowdain/ssdiskdb@0.5.0";
import { run, cleanup, summarize } from "../shared/suite.mjs";
const KEY = Deno.env.get("SSDISKDB_API_KEY")!, SID = Deno.env.get("SSDISKDB_SERVER_ID")!;
const GRPC = Deno.env.get("SSDISKDB_GRPC_URL") || `ssdiskdb+grpc://${KEY}@127.0.0.1:8972/${SID}`;
const HTTP = Deno.env.get("SSDISKDB_URL") || `ssdiskdb://${KEY}@127.0.0.1:8971/${SID}`;
const all: Record<string, unknown[]> = {}; let failures = 0;
for (const [name, uri] of [
  ["deno-grpc", GRPC],
  ["deno-http", HTTP],
]) {
  const p = `e2e:${name}:`; let db;
  try {
    db = await connect(uri);
    const r = await run(db, p);
    const cl = await cleanup(db, p); r.push({ feature: "cleanup", ok: cl.remaining === 0, detail: JSON.stringify(cl) });
    all[name] = r;
  } catch (e) { all[name] = [{ feature: "connect", ok: false, detail: `${(e as Error).name}: ${(e as Error).message}` }]; }
  finally { await db?.close().catch(() => {}); }
  failures += summarize(name, all[name] as never);
}
Deno.writeTextFileSync(new URL("../results/deno.json", import.meta.url), JSON.stringify(all, null, 2));
console.log(`\ndeno ${Deno.version.deno}: ${failures} failing feature(s)`);
Deno.exit(failures ? 1 : 0);
