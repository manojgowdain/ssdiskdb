// bun --env-file=../.env run.mjs   (or through conformance/run.mjs, which sets the variables)
import { connect } from "@manojgowdain/ssdiskdb";
import { run, cleanup, summarize } from "../shared/suite.mjs";
const E = process.env;
const { SSDISKDB_API_KEY: KEY, SSDISKDB_SERVER_ID: SID } = E;
const GRPC = E.SSDISKDB_GRPC_URL || `ssdiskdb+grpc://${KEY}@127.0.0.1:8972/${SID}`;
const HTTP = E.SSDISKDB_URL || `ssdiskdb://${KEY}@127.0.0.1:8971/${SID}`;
const all = {}; let failures = 0;
for (const [name, uri] of [
  ["bun-grpc", GRPC],
  ["bun-http", HTTP],
]) {
  const p = `e2e:${name}:`; let db;
  try {
    db = await connect(uri);
    const r = await run(db, p);
    const cl = await cleanup(db, p); r.push({ feature: "cleanup", ok: cl.remaining === 0, detail: JSON.stringify(cl) });
    all[name] = r;
  } catch (e) { all[name] = [{ feature: "connect", ok: false, detail: `${e.name}: ${e.message}` }]; }
  finally { await db?.close().catch(() => {}); }
  failures += summarize(name, all[name]);
}
await Bun.write(new URL("../results/bun.json", import.meta.url), JSON.stringify(all, null, 2));
console.log(`\nbun ${Bun.version}: ${failures} failing feature(s)`);
process.exit(failures ? 1 : 0);
