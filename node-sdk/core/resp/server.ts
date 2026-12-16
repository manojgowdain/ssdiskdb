import net from "node:net";
import tls from "node:tls";
import type { SSDiskDBClient } from "../index.ts";
import { dispatch, endSubscriptions } from "./commands.ts";
import { CommandLocks, ScanCursors, decodeArg, encodeReply, error } from "./protocol.ts";
import type { CommandEnvironment, ConnectionContext, Reply, RespArg, RespEngine } from "./protocol.ts";

export { SUPPORTED_COMMANDS, isSupportedCommand } from "./commands.ts";

let connectionIds = 0;
/** Stop reading from a connection while this many of its commands wait. */
const MAX_WAITING_COMMANDS = 1024;
const MAX_ARGUMENTS = 1024 * 1024;
/** A subscriber this far behind is disconnected, as Redis does, instead of filling memory. */
const MAX_UNREAD_BYTES = 32 * 1024 * 1024;

function upperName(arg: RespArg | undefined): string {
  return typeof arg === "string" ? arg.toUpperCase() : "";
}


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

export function parseResp(buffer: Buffer<ArrayBufferLike>): { commands: RespArg[][]; rest: Buffer<ArrayBufferLike> } {
  const commands: RespArg[][] = [];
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
    // Redis takes very long commands (MSET or SADD with thousands of members); the 16 MiB request cap bounds them.
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ARGUMENTS) throw new Error("invalid RESP array length");
    let position = headerEnd + 2;
    // Each argument takes at least 6 bytes ("$0\r\n\r\n"): wait for more instead of parsing a long command again and again.
    if (buffer.length - position < count * 6) break;
    const parts: RespArg[] = [];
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
      parts.push(decodeArg(Buffer.from(buffer.subarray(position, position + length))));
      position += length + 2;
    }
    commands.push(parts);
    offset = position;
  }
  return { commands, rest: buffer.subarray(offset) };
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
  const engine = database as unknown as RespEngine;
  const locks = new CommandLocks();
  const cursors = new ScanCursors();
  const running = new Set<Promise<void>>();
  const onConnection = (socket: net.Socket) => {
    sockets.add(socket);
    // A client that resets its connection (ECONNRESET) must not crash the process.
    socket.on("error", () => socket.destroy());
    (database as any).connectionOpened?.();
    socket.once("close", () => {
      sockets.delete(socket);
      (database as any).connectionClosed?.();
    });
    const environment: CommandEnvironment = { db: database, core: database, prefix: "", engine, locks, cursors, password: options.password };
    const closed = new AbortController();
    const send = (reply: Reply) => {
      if (!socket.destroyed) socket.write(encodeReply(reply, context.protocol));
    };
    const context: ConnectionContext = {
      id: ++connectionIds,
      authenticated: !options.password,
      protocol: 2,
      remoteAddress: socket.remoteAddress ?? "",
      signal: closed.signal,
      watched: new Map(),
      channels: new Map(),
      patterns: new Map(),
      push: (reply) => {
        send(reply);
        if (socket.writableLength > MAX_UNREAD_BYTES) socket.destroy();
      }
    };
    socket.once("close", () => {
      closed.abort();
      endSubscriptions(context);
    });
    const refuse = (message: string) => {
      send(error(message));
      socket.destroy();
    };
    const drained = () => new Promise<void>((resolve) => {
      const done = () => { socket.off("drain", done); socket.off("close", done); resolve(); };
      socket.on("drain", done);
      socket.on("close", done);
    });

    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const waiting: RespArg[][] = [];
    let working = false;
    const work = async () => {
      for (let command = waiting.shift(); command; command = waiting.shift()) {
        let reply: Reply;
        try {
          reply = await dispatch(environment, context, command);
        } catch (err: any) {
          reply = error(err?.message || "operation failed");
        }
        send(reply);
        if (upperName(command[0]) === "QUIT") {
          waiting.length = 0;
          socket.end();
        } else if (socket.writableNeedDrain && !socket.destroyed) {
          await drained();
        }
        if (socket.isPaused() && waiting.length < MAX_WAITING_COMMANDS / 2) socket.resume();
      }
      // SUBSCRIBE may have finished after the socket closed.
      if (socket.destroyed) endSubscriptions(context);
    };
    socket.on("data", (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      if (buffer.length > 16 * 1024 * 1024) return refuse("request exceeds maximum size");
      let parsed: ReturnType<typeof parseResp>;
      try {
        parsed = parseResp(buffer);
      } catch (err: any) {
        return refuse(err?.message || "invalid RESP request");
      }
      buffer = parsed.rest;
      for (const command of parsed.commands) waiting.push(command);
      // A long pipeline is slowed down, not refused.
      if (waiting.length > MAX_WAITING_COMMANDS) socket.pause();
      if (working || waiting.length === 0) return;
      working = true;
      const job = work().finally(() => {
        working = false;
        running.delete(job);
      });
      running.add(job);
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
    close: async () => {
      const closing = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      for (const socket of sockets) socket.destroy();
      await closing;
      // Commands already running finish before the database closes under them.
      await Promise.all(running);
    }
  };
}

import { Buffer } from "node:buffer";
