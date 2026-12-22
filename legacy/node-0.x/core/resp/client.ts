/**
 * A small RESP2 client, used by `ssdiskdb migrate` to read from Redis and to
 * write to an SSDiskDB RESP listener. Bulk strings are returned as Buffers,
 * so binary values survive unchanged. No runtime dependency.
 */
import net from "node:net";
import tls from "node:tls";
import { Buffer } from "node:buffer";

export class RespReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RespReplyError";
  }
}

export type RespReply = string | number | Buffer | null | RespReply[] | RespReplyError;
export type RespCommandArg = string | number | Buffer;

export interface RespClientOptions {
  /** Milliseconds to wait for a connection or a reply (default 30 000). */
  timeoutMs?: number;
  /** Extra TLS options for rediss:// URLs (for example a custom CA). */
  tls?: tls.ConnectionOptions;
}

interface ParsedUrl {
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  password?: string;
  database: number;
}

export function parseRedisUrl(url: string): ParsedUrl {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError(`Not a valid Redis URL: ${redactUrl(url)}`);
  }
  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") throw new TypeError("Redis URLs start with redis:// or rediss://");
  const database = parsed.pathname && parsed.pathname !== "/" ? Number(parsed.pathname.slice(1)) : 0;
  if (!Number.isSafeInteger(database) || database < 0) throw new TypeError("The database in a Redis URL must be a number");
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, "") || "127.0.0.1",
    port: parsed.port ? Number(parsed.port) : 6379,
    secure: parsed.protocol === "rediss:",
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    database
  };
}

/** The URL with any password replaced, for logs and reports. */
export function redactUrl(url: string): string {
  return url.replace(/(\/\/[^:/@]*:)[^@]*@/, "$1***@");
}

function encode(args: RespCommandArg[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
  for (const arg of args) {
    const bytes = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), "utf8");
    parts.push(Buffer.from(`$${bytes.length}\r\n`), bytes, Buffer.from("\r\n"));
  }
  return Buffer.concat(parts);
}

/** Parses one reply at `offset`; undefined when the buffer does not hold all of it yet. */
function parseReply(buffer: Buffer, offset: number): [RespReply, number] | undefined {
  const lineEnd = buffer.indexOf("\r\n", offset);
  if (lineEnd < 0) return undefined;
  const type = buffer[offset];
  const line = buffer.subarray(offset + 1, lineEnd).toString("utf8");
  const next = lineEnd + 2;
  switch (type) {
    case 43: return [line, next]; // +
    case 45: return [new RespReplyError(line), next]; // -
    case 58: return [Number(line), next]; // :
    case 36: { // $
      const length = Number(line);
      if (length < 0) return [null, next];
      if (buffer.length < next + length + 2) return undefined;
      return [Buffer.from(buffer.subarray(next, next + length)), next + length + 2];
    }
    case 42: { // *
      const count = Number(line);
      if (count < 0) return [null, next];
      const items: RespReply[] = [];
      let position = next;
      for (let i = 0; i < count; i++) {
        const item = parseReply(buffer, position);
        if (!item) return undefined;
        items.push(item[0]);
        position = item[1];
      }
      return [items, position];
    }
    default:
      throw new Error(`Unexpected RESP reply type ${JSON.stringify(String.fromCharCode(type))}`);
  }
}

export class RespClient {
  private socket?: net.Socket;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private waiting: Array<{ resolve: (reply: RespReply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private readonly timeoutMs: number;

  private constructor(readonly url: string, private readonly target: ParsedUrl, private readonly options: RespClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** Connects, authenticates (AUTH from the URL) and selects the URL's database. */
  static async connect(url: string, options: RespClientOptions = {}): Promise<RespClient> {
    const client = new RespClient(url, parseRedisUrl(url), options);
    await client.open();
    return client;
  }

  get connected(): boolean {
    return Boolean(this.socket && !this.socket.destroyed);
  }

  /** Reconnects if the connection was lost (used between retries). */
  async ensureConnected(): Promise<void> {
    if (!this.connected) await this.open();
  }

  private async open(): Promise<void> {
    const { host, port, secure } = this.target;
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const timer = setTimeout(() => {
        candidate.destroy();
        reject(new Error(`Timed out connecting to ${redactUrl(this.url)}`));
      }, this.timeoutMs);
      const onError = (error: Error) => {
        clearTimeout(timer);
        reject(new Error(`Cannot connect to ${redactUrl(this.url)}: ${error.message}`));
      };
      const candidate: net.Socket = secure
        ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, ...this.options.tls }, () => { clearTimeout(timer); resolve(candidate); })
        : net.connect(port, host, () => { clearTimeout(timer); resolve(candidate); });
      candidate.once("error", onError);
      candidate.once("connect", () => candidate.off("error", onError));
      if (secure) candidate.once("secureConnect", () => candidate.off("error", onError));
    });
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("error", (error) => this.failAll(error));
    socket.on("close", () => this.failAll(new Error("Connection closed")));
    if (this.target.password !== undefined) {
      await this.call(...(this.target.username && this.target.username !== "default"
        ? ["AUTH", this.target.username, this.target.password]
        : ["AUTH", this.target.password]));
    }
    if (this.target.database !== 0) await this.call("SELECT", this.target.database);
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    let offset = 0;
    try {
      while (this.waiting.length > 0) {
        const parsed = parseReply(this.buffer, offset);
        if (!parsed) break;
        offset = parsed[1];
        const waiter = this.waiting.shift()!;
        clearTimeout(waiter.timer);
        waiter.resolve(parsed[0]);
      }
    } catch (error) {
      this.socket?.destroy(error as Error);
      return;
    }
    this.buffer = this.buffer.subarray(offset);
  }

  private failAll(error: Error): void {
    for (const waiter of this.waiting.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  /** Sends commands in one write and returns their replies; error replies are RespReplyError values. */
  pipeline(commands: RespCommandArg[][]): Promise<RespReply[]> {
    if (commands.length === 0) return Promise.resolve([]);
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new Error("Not connected"));
    const replies = commands.map(() => new Promise<RespReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${redactUrl(this.url)}`));
        socket.destroy();
      }, this.timeoutMs);
      this.waiting.push({ resolve, reject, timer });
    }));
    socket.write(Buffer.concat(commands.map(encode)));
    return Promise.all(replies);
  }

  /** Sends one command; an error reply is thrown. */
  async call(...args: RespCommandArg[]): Promise<RespReply> {
    const [reply] = await this.pipeline([args]);
    if (reply instanceof RespReplyError) throw reply;
    return reply;
  }

  async close(): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return;
    await new Promise<void>((resolve) => {
      socket.once("close", () => resolve());
      socket.end();
      setTimeout(() => { socket.destroy(); resolve(); }, 1000).unref?.();
    });
  }
}
