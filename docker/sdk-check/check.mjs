// Node SDK against a running server, over gRPC and HTTP. Used by ../test_image.py.
// Environment: SSDB_HTTP, SSDB_GRPC (host:port), SSDB_ID, SSDB_KEY.
import assert from "node:assert/strict";
import { connect } from "../../node-sdk/dist/esm/index.js";
const { SSDB_HTTP, SSDB_GRPC, SSDB_ID, SSDB_KEY } = process.env;
for (const [type, host] of [["grpc", SSDB_GRPC], ["http", SSDB_HTTP]]) {
  const db = await connect(`ssdiskdb://${SSDB_KEY}@${host}/${SSDB_ID}`, { type });
  const key = (name) => `node:${type}:${name}`;
  await db.set(key("user"), { name: "Asha", tags: ["a", "b"] }, { ttl: 60_000 });
  assert.deepEqual(await db.get(key("user")), { name: "Asha", tags: ["a", "b"] });
  assert.ok((await db.ttl(key("user"))) > 0);
  assert.equal(await db.get(key("missing")), undefined);
  await db.del(key("n")); assert.equal(await db.incr(key("n")), 1); assert.equal(await db.incr(key("n")), 2);
  await db.hset(key("h"), "city", "Bengaluru"); assert.equal(await db.hget(key("h"), "city"), "Bengaluru");
  await Promise.all(Array.from({ length: 200 }, (_, i) => db.set(key(`p${i}`), i)));
  assert.equal(await db.get(key("p199")), 199);
  await db.del(key("user")); assert.equal(await db.get(key("user")), undefined);
  await db.close();
  await assert.rejects(async () => { const bad = await connect(`ssdiskdb://wrong-key@${host}/${SSDB_ID}`, { type }); try { await bad.get("k"); } finally { await bad.close(); } });
  console.log(`node ${type}: ok`);
}
