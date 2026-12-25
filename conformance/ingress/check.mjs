// Run by check.sh: the corpus app app-a through https://<name>, over gRPC, REST and Redis.
import assert from "node:assert/strict";
import tls from "node:tls";
import { connect } from "../../node-sdk/dist/esm/index.js";
const name = process.argv[2];
const [id, key] = ["app-a", "ssdb_corpus_app_a_0000000000000001"];

/** One Redis connection: sends the commands together, resolves to everything received. */
const redis = (password, ...commands) => new Promise((resolve, reject) => {
  const socket = tls.connect({ host: name, port: 6380, servername: name });
  let text = "";
  socket.on("data", (chunk) => (text += chunk)).on("error", reject).on("end", () => resolve(text));
  const all = [["AUTH", id, password], ...commands, ["QUIT"]];
  socket.write(all.map((c) => `*${c.length}\r\n${c.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("")}`).join(""));
});

const db = await connect(`ssdiskdb://${key}@${name}/${id}`); // gRPC over TLS on 443
await db.set("ingress:grpc", "from-grpc");

const rest = async (method, args, apiKey = key) => {
  const reply = await fetch(`https://${name}/v1/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Server-Id": id, "X-API-Key": apiKey }, body: JSON.stringify(args),
  });
  return [reply.status, await reply.text()];
};
const [status, text] = await rest("get", ["ingress:grpc"]);
assert.equal(status, 200); assert.match(text, /from-grpc/);
assert.equal((await rest("set", ["ingress:rest", "from-rest"]))[0], 200);
assert.equal(await db.get("ingress:rest"), "from-rest");

assert.match(await redis(key, ["GET", "ingress:grpc"], ["SET", "ingress:redis", "from-redis"]), /from-grpc/);
assert.equal(await db.get("ingress:redis"), "from-redis");

assert.equal((await rest("get", ["ingress:grpc"], "wrong"))[0], 403);
const refused = await redis("wrong", ["GET", "ingress:grpc"]);
assert.match(refused, /-WRONGPASS/); assert.doesNotMatch(refused, /from-grpc/);
await assert.rejects(async () => { const bad = await connect(`ssdiskdb://wrong@${name}/${id}`); try { await bad.get("ingress:grpc"); } finally { await bad.close(); } });
await db.close();
console.log("ingress: gRPC, REST and Redis share one app through TLS, and a wrong key is refused");
