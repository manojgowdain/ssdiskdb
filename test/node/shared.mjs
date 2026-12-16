import { connect } from "@manojgowdain/ssdiskdb";
import { createClient } from "redis";
const E = process.env, K = ["from-go", "from-python", "from-node", "from-redis"].map((k) => `e2e:shared:${k}`);
const mine = await connect(`ssdiskdb+grpc://${E.SSDISKDB_API_KEY}@127.0.0.1:8972/${E.SSDISKDB_SERVER_ID}`);
const other = await connect(`ssdiskdb+grpc://${E.SSDISKDB_OTHER_API_KEY}@127.0.0.1:8972/${E.SSDISKDB_OTHER_SERVER_ID}`);
const r = createClient({ url: `redis://${E.SSDISKDB_SERVER_ID}:${E.SSDISKDB_API_KEY}@127.0.0.1:6379` }); await r.connect();
const ro = createClient({ url: `redis://${E.SSDISKDB_OTHER_SERVER_ID}:${E.SSDISKDB_OTHER_API_KEY}@127.0.0.1:6379` }); await ro.connect();
const main = createClient({ url: E.REDIS_URL }); await main.connect();
const mode = process.argv[2];
if (mode === "write") {
  await mine.set(K[2], { lang: "node", n: 42 });
  await r.set(K[3], "redis-string");
  console.log("node + node-redis wrote");
} else if (mode === "read") {
  for (const k of K) console.log(`node read ${k} = ${JSON.stringify(await mine.get(k))} | redis(e2e-test) = ${await r.get(k)}`);
  for (const k of K) console.log(`ISOLATION ${k}: e2e-other native=${JSON.stringify(await other.get(k))} e2e-other redis=${await ro.get(k)} main-keyspace redis=${await main.get(k)}`);
  console.log("e2e-other keys e2e:shared:* =", JSON.stringify(await other.keys("e2e:shared:*")));
} else if (mode === "clean") {
  for (const k of K) await mine.del(k);
  console.log("left:", JSON.stringify(await mine.keys("e2e:shared:*")));
}
await Promise.all([mine.close(), other.close(), r.quit(), ro.quit(), main.quit()]);
