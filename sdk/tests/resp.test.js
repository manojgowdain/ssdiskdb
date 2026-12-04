const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { openDb } = require("./helpers.cjs");

/** Reads one RESP reply from `buffer` at `offset`: [value, nextOffset], or undefined if incomplete. */
function readReply(buffer, offset = 0) {
  const lineEnd = buffer.indexOf("\r\n", offset);
  if (lineEnd < 0) return undefined;
  const type = buffer[offset];
  const line = buffer.subarray(offset + 1, lineEnd).toString();
  const next = lineEnd + 2;
  if (type === 43) return [line, next]; // +
  if (type === 45) return [new Error(line), next]; // -
  if (type === 58) return [Number(line), next]; // :
  if (type === 36) { // $
    const length = Number(line);
    if (length < 0) return [null, next];
    if (buffer.length < next + length + 2) return undefined;
    return [buffer.subarray(next, next + length).toString(), next + length + 2];
  }
  if (type === 42) { // *
    const count = Number(line);
    const items = [];
    let position = next;
    for (let i = 0; i < count; i++) {
      const item = readReply(buffer, position);
      if (!item) return undefined;
      items.push(item[0]);
      position = item[1];
    }
    return [items, position];
  }
  throw new Error(`unexpected reply type ${String.fromCharCode(type)}`);
}

function encode(args) {
  return `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(String(arg))}\r\n${arg}\r\n`).join("")}`;
}

async function session(t, db) {
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0 });
  const socket = net.connect(Number(address.slice(address.lastIndexOf(":") + 1)), "127.0.0.1");
  t.after(() => socket.destroy());
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  let buffer = Buffer.alloc(0);
  const waiting = [];
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (waiting.length > 0) {
      const reply = readReply(buffer);
      if (!reply) break;
      buffer = buffer.subarray(reply[1]);
      waiting.shift()(reply[0]);
    }
  });
  const raw = (payload) => new Promise((resolve) => { waiting.push(resolve); socket.write(payload); });
  return { send: (...args) => raw(encode(args)), raw };
}

test("RESP SET supports EX, PX, NX, XX, GET and KEEPTTL", async (t) => {
  const { db } = await openDb(t);
  const { send } = await session(t, db);
  assert.equal(await send("SET", "lock", "a", "NX", "PX", "30000"), "OK");
  assert.equal(await send("SET", "lock", "b", "NX"), null);
  assert.equal(await send("GET", "lock"), "a");
  assert.ok((await send("PTTL", "lock")) > 29_000);

  assert.equal(await send("SET", "t", "v", "EX", "100"), "OK");
  const ttl = await send("TTL", "t");
  assert.ok(ttl > 90 && ttl <= 100, String(ttl));
  assert.equal(await send("SET", "t", "w", "KEEPTTL"), "OK");
  assert.ok((await send("TTL", "t")) > 90, "KEEPTTL keeps the expiry");
  assert.equal(await send("SET", "t", "x"), "OK");
  assert.equal(await send("TTL", "t"), -1, "a plain SET clears the expiry");

  assert.equal(await send("SET", "absent", "v", "XX"), null);
  assert.equal(await send("GET", "absent"), null);
  assert.equal(await send("SET", "t", "y", "XX", "GET"), "x");
  assert.equal(await send("GET", "t"), "y");
  assert.equal(await send("SET", "fresh", "1", "GET"), null);

  for (const args of [["NX", "XX"], ["EX", "10", "PX", "10"], ["EX", "10", "KEEPTTL"], ["EX"], ["BOGUS"]]) {
    const reply = await send("SET", "k", "v", ...args);
    assert.ok(reply instanceof Error && /^ERR syntax error/.test(reply.message), `${args.join(" ")} -> ${reply}`);
  }
  for (const amount of ["0", "-5", "1.5", "abc"]) {
    const reply = await send("SET", "k", "v", "EX", amount);
    assert.ok(reply instanceof Error && /invalid expire time/.test(reply.message), amount);
  }
});

test("RESP MSET, multi-pair ZADD and nil ZRANK", async (t) => {
  const { db } = await openDb(t);
  const { send } = await session(t, db);
  assert.equal(await send("MSET", "a", "1", "b", "2"), "OK");
  assert.deepEqual(await send("MGET", "a", "b"), ["1", "2"]);
  assert.ok((await send("MSET", "a", "1", "b")) instanceof Error);

  assert.equal(await send("ZADD", "z", "1", "a", "2", "b"), 2);
  assert.equal(await send("ZADD", "z", "3", "a", "4", "c"), 1, "only new members count");
  assert.deepEqual(await send("ZRANGE", "z", "0", "-1"), ["b", "a", "c"]);
  assert.equal(await send("ZRANK", "z", "b"), 0);
  assert.equal(await send("ZRANK", "z", "nope"), null);
  assert.ok((await send("ZADD", "z", "x", "m")) instanceof Error);
  assert.ok((await send("ZADD", "z", "1")) instanceof Error);
});

test("RESP accepts inline commands and refuses SUBSCRIBE clearly", async (t) => {
  const { db } = await openDb(t);
  const { raw, send } = await session(t, db);
  assert.equal(await raw("PING\r\n"), "PONG");
  assert.equal(await raw("SET inline  value\r\n"), "OK");
  assert.equal(await send("GET", "inline"), "value");
  const reply = await send("SUBSCRIBE", "news");
  assert.ok(reply instanceof Error);
  assert.equal(reply.message, "ERR SUBSCRIBE is not supported; use the Node API");
});

test("an HTTP request to the RESP port closes the connection before its body runs", async (t) => {
  // A web page can POST to 127.0.0.1:<resp port>; with inline commands its body
  // lines would otherwise run as commands (the cross-protocol attack Redis blocks).
  const { db } = await openDb(t);
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0 });
  const port = Number(address.slice(address.lastIndexOf(":") + 1));
  for (const request of [
    ["POST / HTTP/1.1", "Host: 127.0.0.1", "Content-Length: 15", "", "SET pwned yes", ""].join("\r\n"),
    ["PUT / HTTP/1.1", "Host: 127.0.0.1", "Content-Length: 15", "", "SET pwned yes", ""].join("\r\n")
  ]) {
    const reply = await new Promise((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1");
      let data = "";
      const timer = setTimeout(() => { socket.destroy(); resolve({ data, closed: false }); }, 2000);
      socket.on("data", (chunk) => { data += chunk; });
      socket.on("close", () => { clearTimeout(timer); resolve({ data, closed: true }); });
      socket.on("error", reject);
      socket.write(request);
    });
    assert.ok(reply.closed, `${request.slice(0, 4)}: the server closes the connection`);
    assert.match(reply.data, /^-ERR .*HTTP/m, request.slice(0, 4));
  }
  assert.equal(await db.get("pwned"), undefined);
});

test("core errors are not double-prefixed over RESP", async (t) => {
  const { db } = await openDb(t);
  const { send } = await session(t, db);
  await send("SET", "word", "abc");
  const reply = await send("INCR", "word");
  assert.equal(reply.message, "ERR value is not an integer or out of range");
});

test("the Node API set() takes the same nx/xx/keepTtl/get options", async (t) => {
  const { db } = await openDb(t);
  assert.equal(await db.set("k", "a", { nx: true, ttl: 60_000 }), 1);
  assert.equal(await db.set("k", "b", { nx: true }), 0);
  assert.equal(await db.set("k", "c", { xx: true, keepTtl: true }), 1);
  assert.ok(await db.pttl("k") > 0);
  assert.equal(await db.set("k", "d", { get: true }), "c");
  assert.equal(await db.pttl("k"), -1);
  assert.equal(await db.set("none", "x", { xx: true }), 0);
  await assert.rejects(db.set("k", "v", { nx: true, xx: true }), /syntax error/);
  await assert.rejects(db.set("k", "v", { keepTtl: true, ttl: 5 }), /syntax error/);
});
