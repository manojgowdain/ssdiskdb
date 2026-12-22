// Sends Redis commands for the migration checks (cli/test-migrate.sh), with no
// dependencies: one JSON array per line on standard input, each item a string
// or {"hex":"c328"} for binary bytes. Prints one reply per line as JSON
// (bulk strings as text when UTF-8, else {"hex":…}; errors as {"error":…}).
//   echo '["SET","k","v"]' | node cli/redis-cmd.mjs redis://127.0.0.1:6379
import { connect } from "node:net";
import { createInterface } from "node:readline";

const url = new URL(process.argv[2] || "redis://127.0.0.1:6379");
const socket = connect(Number(url.port || 6379), url.hostname || "127.0.0.1");
let buffer = Buffer.alloc(0);
let waiting = null;

const utf8 = (b) => { const s = b.toString("utf8"); return Buffer.from(s, "utf8").equals(b) ? s : { hex: b.toString("hex") }; };

function parse(buf, offset) {
  const end = buf.indexOf("\r\n", offset);
  if (end < 0) return undefined;
  const type = String.fromCharCode(buf[offset]);
  const line = buf.subarray(offset + 1, end).toString();
  const next = end + 2;
  if (type === "+") return [line, next];
  if (type === "-") return [{ error: line }, next];
  if (type === ":") return [Number(line), next];
  if (type === "$") {
    const n = Number(line);
    if (n < 0) return [null, next];
    if (buf.length < next + n + 2) return undefined;
    return [utf8(buf.subarray(next, next + n)), next + n + 2];
  }
  if (type === "*") {
    const n = Number(line);
    if (n < 0) return [null, next];
    const items = [];
    let at = next;
    for (let i = 0; i < n; i++) {
      const r = parse(buf, at);
      if (!r) return undefined;
      items.push(r[0]);
      at = r[1];
    }
    return [items, at];
  }
  throw new Error(`unexpected reply ${type}`);
}

socket.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  const r = parse(buffer, 0);
  if (r && waiting) {
    buffer = buffer.subarray(r[1]);
    const done = waiting;
    waiting = null;
    done(r[0]);
  }
});

function send(args) {
  const parts = [Buffer.from(`*${args.length}\r\n`)];
  for (const arg of args) {
    const b = typeof arg === "object" ? Buffer.from(arg.hex, "hex") : Buffer.from(String(arg));
    parts.push(Buffer.from(`$${b.length}\r\n`), b, Buffer.from("\r\n"));
  }
  return new Promise((resolve) => { waiting = resolve; socket.write(Buffer.concat(parts)); });
}

if (url.password) await send(url.username ? ["AUTH", decodeURIComponent(url.username), decodeURIComponent(url.password)] : ["AUTH", decodeURIComponent(url.password)]);
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  console.log(JSON.stringify(await send(JSON.parse(line))));
}
socket.end();
