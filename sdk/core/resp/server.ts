import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";
import type { SSDiskDBClient } from "../index.ts";

export interface RespServerOptions {
  host?: string;
  port?: number;
  password?: string;
  tls?: {
    key: Buffer | string;
    cert: Buffer | string;
    ca?: Buffer | string | Array<Buffer | string>;
    requestClientCertificate?: boolean;
    rejectUnauthorized?: boolean;
  };
}

export interface RespServerHandle {
  address: string;
  close(): Promise<void>;
}

function simpleString(value: string): Buffer {
  return Buffer.from(`+${value.replace(/\r|\n/g, "")}\r\n`);
}

function error(value: string): Buffer {
  // Messages that already carry a Redis error code are sent as they are.
  const prefix = /^(ERR|WRONGTYPE|NOAUTH|EXECABORT) /.test(value) ? "" : "ERR ";
  return Buffer.from(`-${prefix}${value.replace(/\r|\n/g, "")}\r\n`);
}

function integer(value: number): Buffer {
  return Buffer.from(`:${Math.trunc(value)}\r\n`);
}

function bulk(value: any): Buffer {
  if (value === undefined || value === null) return Buffer.from("$-1\r\n");
  const text = Buffer.isBuffer(value) ? value : typeof value === "string" ? value : JSON.stringify(value);
  const buffer = Buffer.isBuffer(text) ? text : Buffer.from(String(text));
  return Buffer.concat([Buffer.from(`$${buffer.length}\r\n`), buffer, Buffer.from("\r\n")]);
}

function array(values: any[]): Buffer {
  if (values.length === 0) return Buffer.from("*0\r\n");
  return Buffer.concat([Buffer.from(`*${values.length}\r\n`), ...values.map(bulk)]);
}

export function parseResp(buffer: Buffer<ArrayBufferLike>): { commands: string[][]; rest: Buffer<ArrayBufferLike> } {
  const commands: string[][] = [];
  let offset = 0;
  while (offset < buffer.length) {
    if (buffer[offset] !== 42) {
      // An inline command (what telnet or nc send): one line, split on spaces.
      const lineEnd = buffer.indexOf("\n", offset);
      if (lineEnd < 0) {
        if (buffer.length - offset > 64 * 1024) throw new Error("Protocol error: too big inline request");
        break;
      }
      const parts = buffer.subarray(offset, lineEnd).toString("utf8").replace(/\r$/, "").split(" ").filter((part) => part.length > 0);
      // Like Redis: an HTTP request line or header means a web page is talking to
      // this port (cross-protocol attack). Throwing closes the connection before
      // any command parsed with it, or the request body, can run.
      const head = parts[0]?.toUpperCase();
      const requestLine = parts.length === 3 && /^(\/|\*$|https?:)/i.test(parts[1]) && /^HTTP\/\d/i.test(parts[2]);
      if (head === "POST" || head === "HOST:" || requestLine) {
        throw new Error("Protocol error: this looks like an HTTP request; closing the connection");
      }
      if (parts.length > 0) commands.push(parts);
      offset = lineEnd + 1;
      continue;
    }
    const headerEnd = buffer.indexOf("\r\n", offset);
    if (headerEnd < 0) break;
    const rawCount = buffer.subarray(offset + 1, headerEnd).toString();
    if (!/^(0|[1-9]\d*)$/.test(rawCount)) throw new Error("invalid RESP array length");
    const count = Number(rawCount);
    if (!Number.isSafeInteger(count) || count < 0 || count > 1024) throw new Error("invalid RESP array length");
    let position = headerEnd + 2;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      if (position >= buffer.length) return { commands, rest: buffer.subarray(offset) };
      if (buffer[position] !== 36) throw new Error("expected RESP bulk string");
      const lengthEnd = buffer.indexOf("\r\n", position);
      if (lengthEnd < 0) return { commands, rest: buffer.subarray(offset) };
      const rawLength = buffer.subarray(position + 1, lengthEnd).toString();
      if (!/^(0|[1-9]\d*)$/.test(rawLength)) throw new Error("invalid RESP bulk string length");
      const length = Number(rawLength);
      if (!Number.isSafeInteger(length) || length < 0 || length > 16 * 1024 * 1024) throw new Error("invalid RESP bulk string length");
      position = lengthEnd + 2;
      if (position + length + 2 > buffer.length) return { commands, rest: buffer.subarray(offset) };
      if (buffer[position + length] !== 13 || buffer[position + length + 1] !== 10) throw new Error("invalid RESP bulk string terminator");
      parts.push(buffer.subarray(position, position + length).toString("utf8"));
      position += length + 2;
    }
    commands.push(parts);
    offset = position;
  }
  return { commands, rest: buffer.subarray(offset) };
}

function number(value: string | undefined): number {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed)) throw new RangeError("ERR value is not a valid float");
  return parsed;
}

/** SET key value [NX | XX] [GET] [EX seconds | PX milliseconds | KEEPTTL] */
async function respSet(db: SSDiskDBClient, args: string[]): Promise<Buffer> {
  if (args.length < 2) return error("wrong number of arguments for 'set' command");
  const [key, value, ...flags] = args;
  const options: { ttl?: number; nx?: boolean; xx?: boolean; keepTtl?: boolean; get?: boolean } = {};
  let expiry = false;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i].toUpperCase();
    if (flag === "NX" && !options.xx) options.nx = true;
    else if (flag === "XX" && !options.nx) options.xx = true;
    else if (flag === "GET") options.get = true;
    else if (flag === "KEEPTTL" && !expiry) options.keepTtl = true;
    else if ((flag === "EX" || flag === "PX") && !expiry && !options.keepTtl && i + 1 < flags.length) {
      const amount = flags[++i];
      if (!/^[1-9]\d*$/.test(amount) || !Number.isSafeInteger(Number(amount) * 1000)) {
        return error("invalid expire time in 'set' command");
      }
      options.ttl = flag === "EX" ? Number(amount) * 1000 : Number(amount);
      expiry = true;
    } else {
      return error("syntax error");
    }
  }
  const result = await db.set(key, value, options);
  if (options.get) return bulk(result);
  return result === 0 ? bulk(null) : simpleString("OK");
}

/** ZADD key score member [score member ...]: the number of members that were new. */
async function respZadd(db: SSDiskDBClient, args: string[]): Promise<Buffer> {
  if (args.length < 3 || (args.length - 1) % 2 !== 0) return error("wrong number of arguments for 'zadd' command");
  const [key, ...pairs] = args;
  const entries: Array<[number, string]> = [];
  for (let i = 0; i < pairs.length; i += 2) entries.push([number(pairs[i]), pairs[i + 1]]);
  let added = 0;
  for (const [score, member] of entries) {
    if (await db.zscore(key, member) === undefined) added++;
    await db.zset(key, member, score);
  }
  return integer(added);
}

export async function startRespServer(database: SSDiskDBClient, options: RespServerOptions = {}): Promise<RespServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 6379;
  const isLoopback = host === "127.0.0.1" || host === "::1";
  if (!isLoopback && (!options.password || !options.tls)) {
    throw new Error("Non-loopback RESP listeners require both a password and TLS certificates");
  }
  if (options.tls?.requestClientCertificate && options.tls.rejectUnauthorized === false) {
    throw new Error("RESP mutual TLS cannot disable client certificate validation");
  }
  const sockets = new Set<net.Socket>();
  const onConnection = (socket: net.Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let authenticated = !options.password;
    let pending = Promise.resolve();
    let queuedCommands = 0;
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([Buffer.from(buffer), Buffer.from(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength)]);
      if (buffer.length > 16 * 1024 * 1024) {
        socket.write(error("request exceeds maximum size"));
        socket.destroy();
        return;
      }
      let parsed: ReturnType<typeof parseResp>;
      try {
        parsed = parseResp(buffer);
      } catch (err: any) {
        socket.write(error(err?.message || "invalid RESP request"));
        socket.destroy();
        return;
      }
      buffer = parsed.rest;
      queuedCommands += parsed.commands.length;
      if (queuedCommands > 1024) {
        socket.write(error("too many queued commands"));
        socket.destroy();
        return;
      }
      pending = pending.then(async () => {
        for (const command of parsed.commands) {
          try {
            const response = await dispatch(database, command, options.password, () => authenticated = true, () => authenticated);
            socket.write(response);
          } catch (err: any) {
            socket.write(error(err?.message || "operation failed"));
          }
        }
      }).finally(() => queuedCommands -= parsed.commands.length);
    });
  };
  const server: net.Server = options.tls
    ? tls.createServer({
        key: options.tls.key,
        cert: options.tls.cert,
        ca: options.tls.ca,
        minVersion: "TLSv1.2",
        requestCert: options.tls.requestClientCertificate ?? false,
        rejectUnauthorized: options.tls.rejectUnauthorized ?? true
      }, onConnection)
    : net.createServer(onConnection);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  const boundAddress = typeof address === "object" && address
    ? `${host}:${address.port}`
    : `${host}:${port}`;
  return {
    address: boundAddress,
    close: () => new Promise<void>((resolve, reject) => {
      for (const socket of sockets) socket.destroy();
      server.close((error) => error ? reject(error) : resolve());
    })
  };
}

async function dispatch(
  db: SSDiskDBClient,
  command: string[],
  password: string | undefined,
  markAuthenticated: () => void,
  isAuthenticated: () => boolean
): Promise<Buffer> {
  const name = (command.shift() || "").toUpperCase();
  if (name === "AUTH") {
    const supplied = command.length === 2 ? command[1] : command[0];
    if (!password || typeof supplied !== "string") return error("invalid username-password pair");
    const expected = crypto.createHash("sha256").update(password).digest();
    const actual = crypto.createHash("sha256").update(supplied).digest();
    if (!crypto.timingSafeEqual(expected, actual)) {
      return error("invalid username-password pair");
    }
    markAuthenticated();
    return simpleString("OK");
  }
  if (!isAuthenticated() && name !== "PING") return error("NOAUTH Authentication required.");
  if (name === "PING") return simpleString(command[0] || "PONG");
  if (name === "ECHO") return bulk(command[0] ?? "");
  if (name === "SELECT") {
    if (command[0] !== "0") return error("DB index is out of range");
    return simpleString("OK");
  }
  if (name === "SET") return respSet(db, command);
  if (name === "MSET") {
    if (command.length === 0 || command.length % 2 !== 0) return error("wrong number of arguments for 'mset' command");
    const entries: Array<[string, string]> = [];
    for (let i = 0; i < command.length; i += 2) entries.push([command[i], command[i + 1]]);
    await db.mset(entries);
    return simpleString("OK");
  }
  if (name === "GET") return bulk(await db.get(command[0]));
  if (name === "DEL" || name === "UNLINK") {
    const method = name === "UNLINK" ? db.unlink.bind(db) : db.del.bind(db);
    let affected = 0;
    for (const key of command) affected += await method(key);
    return integer(affected);
  }
  if (name === "EXISTS") {
    let count = 0;
    for (const key of command) if (await db.exists(key)) count++;
    return integer(count);
  }
  if (name === "TTL") {
    // The Node API counts milliseconds; RESP TTL is seconds, rounded like Redis.
    const remaining = await db.ttl(command[0]);
    return integer(remaining < 0 ? remaining : Math.round(remaining / 1000));
  }
  if (name === "PTTL") return integer(await db.pttl(command[0]));
  if (name === "EXPIRE") return integer(await db.expire(command[0], number(command[1]) * 1000) ? 1 : 0);
  if (name === "PEXPIRE") return integer(await db.pexpire(command[0], number(command[1])) ? 1 : 0);
  if (name === "PERSIST") return integer(await db.persist(command[0]) ? 1 : 0);
  if (name === "TYPE") return simpleString(await db.type(command[0]));
  if (name === "INCR") return integer(await db.incr(command[0], 1));
  if (name === "DECR") return integer(await db.decr(command[0], 1));
  if (name === "INCRBY") return integer(await db.incrby(command[0], number(command[1])));
  if (name === "DECRBY") return integer(await db.decrby(command[0], number(command[1])));
  if (name === "MGET") return array(await db.mget(command));
  if (name === "APPEND") return integer(await db.append(command[0], command[1]));
  if (name === "STRLEN") return integer(await db.strlen(command[0]));
  if (name === "HSET") {
    const values: Record<string, any> = {};
    for (let i = 1; i < command.length; i += 2) values[command[i]] = command[i + 1];
    return integer(await db.hmset(command[0], values));
  }
  if (name === "HGET") return bulk(await db.hget(command[0], command[1]));
  if (name === "HGETALL") {
    const values = await db.hgetall(command[0]);
    return array(Object.entries(values).flat());
  }
  if (name === "HDEL") {
    let affected = 0;
    for (const field of command.slice(1)) affected += await db.hdel(command[0], field);
    return integer(affected);
  }
  if (name === "LPUSH") return integer(await db.lpush(command[0], command.slice(1)));
  if (name === "RPUSH") return integer(await db.rpush(command[0], command.slice(1)));
  if (name === "LPOP") return bulk(await db.lpop(command[0]));
  if (name === "RPOP") return bulk(await db.rpop(command[0]));
  if (name === "LRANGE") return array(await db.lrange(command[0], number(command[1]), number(command[2])));
  if (name === "LLEN") return integer(await db.llen(command[0]));
  if (name === "SADD") return integer(await db.sadd(command[0], command.slice(1)));
  if (name === "SREM") return integer(await db.srem(command[0], command.slice(1)));
  if (name === "SMEMBERS") return array(await db.smembers(command[0]));
  if (name === "SISMEMBER") return integer(await db.sismember(command[0], command[1]) ? 1 : 0);
  if (name === "SCARD") return integer(await db.scard(command[0]));
  if (name === "ZADD") return respZadd(db, command);
  if (name === "ZREM") return integer(await db.zrem(command[0], command[1]));
  if (name === "ZRANGE") return array(await db.zrange(command[0], number(command[1]), number(command[2])));
  if (name === "ZSCORE") return bulk(await db.zscore(command[0], command[1]));
  if (name === "ZRANK") {
    const rank = await db.zrank(command[0], command[1]);
    return rank === undefined ? bulk(null) : integer(rank);
  }
  if (name === "ZCARD") return integer(await db.zcard(command[0]));
  if (name === "PUBLISH") return integer(await db.publish(command[0], command[1]));
  if (name === "KEYS") return array(await db.keys(command[0] || "*"));
  if (name === "DBSIZE") return integer(await db.dbsize());
  if (name === "FLUSHDB" || name === "FLUSHALL") {
    await db.flush();
    return simpleString("OK");
  }
  if (name === "QUIT") return simpleString("OK");
  if (["SUBSCRIBE", "PSUBSCRIBE", "UNSUBSCRIBE", "PUNSUBSCRIBE", "SSUBSCRIBE"].includes(name)) {
    return error(`${name} is not supported; use the Node API`);
  }
  return error(`unknown command '${name}'`);
}

import { Buffer } from "node:buffer";
