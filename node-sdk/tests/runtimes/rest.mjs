// The REST examples of the website page content/protocols/rest-api.md, with plain fetch and
// no SDK, on Node, Bun or Deno; then the same data read back through the SDK
// over gRPC, which shows both protocols share one namespace.
//   <runtime> rest.mjs <client-module-url> <http-base-url> <server-id> <api-key> <grpc-uri>
// deno-lint-ignore no-explicit-any
const g = /** @type {any} */ (globalThis);
const args = g.Deno ? g.Deno.args : g.process.argv.slice(2);
const [moduleUrl, base, serverId, apiKey, grpcUri] = args;
const sdk = await import(moduleUrl);

const failures = [];
const check = (label, ok, detail) => { if (!ok) failures.push(`${label}: ${JSON.stringify(detail)}`); };
const basic = { Authorization: "Basic " + btoa(`${serverId}:${apiKey}`) };
const bearer = { Authorization: `Bearer ${apiKey}`, "X-Server-Id": serverId };
const key = `e2e:rest:${Date.now()}`;

// curl -u "$SERVER_ID:$API_KEY" -X PUT http://localhost:8971/v1/kv/user:1 -d '{"name":"Asha"}'
let res = await fetch(`${base}/v1/kv/${key}:user`, { method: "PUT", headers: { ...basic, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Asha" }) });
check("PUT /v1/kv", res.ok, [res.status, await res.text()]);
// ... ?ttl=3600000
res = await fetch(`${base}/v1/kv/${key}:session?ttl=3600000`, { method: "PUT", headers: { ...basic, "Content-Type": "application/json" }, body: JSON.stringify("token") });
check("PUT /v1/kv?ttl", res.ok, res.status);
res = await fetch(`${base}/v1/kv/${key}:session`, { headers: basic });
const session = await res.json();
check("GET /v1/kv ttl", res.ok && session.ttl > 0 && session.ttl <= 3600000, session);
// curl -u ... http://localhost:8971/v1/incrby -d '["views", 5]'
res = await fetch(`${base}/v1/incrby`, { method: "POST", headers: bearer, body: JSON.stringify([`${key}:views`, 5]) });
const views = await res.json();
check("POST /v1/incrby (Bearer)", res.ok && JSON.stringify(views).includes("5"), views);
res = await fetch(`${base}/v1/hset`, { method: "POST", headers: basic, body: JSON.stringify([`${key}:profile`, "city", "Mysuru"]) });
check("POST /v1/hset", res.ok, res.status);
// The JavaScript (fetch) example: GET a read operation with arguments in the path.
res = await fetch(`${base}/v1/get/${key}:user`, { headers: basic });
const got = await res.json();
check("GET /v1/get", res.ok && JSON.stringify(got).includes("Asha"), got);
res = await fetch(`${base}/v1/get/${key}:user`, { headers: { Authorization: "Basic " + btoa(`${serverId}:wrong`) } });
check("a wrong key is refused", res.status === 401 || res.status === 403, res.status);
// A page on another site cannot use the API: the preflight is refused and no CORS header is sent.
res = await fetch(`${base}/v1/get/${key}:user`, { method: "OPTIONS", headers: { Origin: "https://elsewhere.example", "Access-Control-Request-Method": "GET" } });
check("cross-site preflight refused", res.status === 403 && !res.headers.get("access-control-allow-origin"), res.status);

// The same keys through the SDK over gRPC.
const db = await sdk.connect(grpcUri);
try {
  check("gRPC reads REST's key", JSON.stringify(await db.get(`${key}:user`)) === JSON.stringify({ name: "Asha" }), await db.get(`${key}:user`));
  check("gRPC reads REST's hash", (await db.hget(`${key}:profile`, "city")) === "Mysuru", await db.hget(`${key}:profile`, "city"));
  check("gRPC reads REST's counter", (await db.incr(`${key}:views`)) === 6, null);
  await db.set(`${key}:from-grpc`, { via: "grpc" });
  res = await fetch(`${base}/v1/kv/${key}:from-grpc`, { headers: basic });
  const back = await res.json();
  check("REST reads gRPC's key", res.ok && JSON.stringify(back).includes("grpc"), back);
} finally {
  for (const k of await db.keys(`${key}:*`)) await db.del(k);
  await db.close();
}

const runtime = g.Deno ? "deno" : g.Bun ? "bun" : "node";
for (const f of failures) console.log(`  FAIL ${f}`);
console.log(`${runtime} REST examples: ${failures.length ? `${failures.length} failing` : "all passed"}`);
if (failures.length) g.Deno ? g.Deno.exit(1) : g.process.exit(1);
