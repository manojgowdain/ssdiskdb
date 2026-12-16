// Deno: the JSR package over gRPC and HTTP, plus embedded mode.
import * as mod from "jsr:@manojgowdain/ssdiskdb@0.5.0";
const { SSDiskDB, connect } = mod;
import { loadEnv, createReporter, dataChecks, remoteChecks } from "../node/suite.mjs";

const env = loadEnv();
const r = createReporter(`deno ${Deno.version.deno}`);
for (const [label, url] of [["grpc", env.SSDISKDB_GRPC_URL], ["http", env.SSDISKDB_URL]]) {
  let db;
  await r.check(`${label}: connect from JSR (outside the repo)`, async () => { db = await connect(url); });
  if (!db) continue;
  await dataChecks(db, r, label, `deno-${label}:`);
  await db.close();
}
await remoteChecks(connect, env, r, "remote", "deno:");
// Embedded mode is not a server check: conformance/run.mjs sets SSDISKDB_EMBEDDED=0 to skip it.
if (env.SSDISKDB_EMBEDDED !== "0") await r.check("embedded: open/set/get/close", async () => {
  const folder = await Deno.makeTempDir({ prefix: "ssdiskdb-deno-" });
  const db = new SSDiskDB(folder);
  await db.set("k", { a: 1 });
  r.eq(await db.get("k"), { a: 1 });
  await db.close();
  await Deno.remove(folder, { recursive: true });
});
await r.check("jsr: default export matches npm (import SSDiskDB from ...)", () => {
  r.truthy("default" in mod, "JSR module has no default export; npm does. mod.ts needs: export { default } from \"./core/index.ts\";");
});
Deno.exit(r.report() ? 0 : 1);
