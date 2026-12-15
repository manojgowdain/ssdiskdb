/**
 * RESP replies and argument parsing. Commands build protocol-neutral replies;
 * encodeReply() writes them as RESP2 or RESP3, whichever the connection chose
 * with HELLO.
 */
import { Buffer } from "node:buffer";
import type { SSDiskDBClient } from "../index.ts";

/** A command argument: a string when it is valid UTF-8, else the raw bytes. */
export type RespArg = string | Buffer;
export type Protocol = 2 | 3;

export type Reply =
  | { kind: "simple" | "error"; text: string }
  | { kind: "integer" | "double"; value: number }
  | { kind: "bulk"; value: any }
  | { kind: "array" | "set" | "push"; items: Reply[] }
  | { kind: "map"; entries: Array<[Reply, Reply]> }
  | { kind: "nullArray" }
  /** Several replies to one command, such as SUBSCRIBE a b. */
  | { kind: "many"; items: Reply[] };

/** Engine access beyond the public client API; names here are storage names. */
export interface RespEngine {
  editCollection<T>(kind: "s" | "l" | "st" | "x" | "geo", name: string, edit: (current: any) => { value?: any; keep?: boolean; result: T }): Promise<T>;
  readCollection(kind: "l" | "st" | "x" | "geo", name: string): Promise<any[]>;
  sharedExpiry(kind: "h" | "z", name: string): Promise<number | undefined>;
  fingerprint(name: string): Promise<string>;
  copyKey(source: string, destination: string): Promise<boolean>;
  nextWrite(kind: "l" | "z" | "x", names: string[], timeoutMs: number, signal: AbortSignal): { done: Promise<void>; cancel(): void };
}

export interface ConnectionContext {
  id: number;
  name?: string;
  authenticated: boolean;
  protocol: Protocol;
  remoteAddress: string;
  /** Aborted when the socket closes, so a blocked command stops waiting. */
  signal: AbortSignal;
  /** Sends a reply nobody asked for (a Pub/Sub message). */
  push(reply: Reply): void;
  /** Queued commands between MULTI and EXEC; undefined outside a transaction. */
  queue?: RespArg[][];
  /** A queued command was rejected: EXEC must abort. */
  queueFailed?: boolean;
  /** EXEC is running and already holds every lock. */
  executing?: boolean;
  /** WATCHed keys and what they held. */
  watched: Map<string, string>;
  channels: Map<string, { unsubscribe(): void }>;
  patterns: Map<string, { unsubscribe(): void }>;
  libName?: string;
  libVersion?: string;
}

export interface CommandEnvironment {
  /** The keyspace this connection sees: everything, or one server's namespace. */
  db: SSDiskDBClient;
  /** Prepended to a key to get its storage name; empty for the main keyspace. */
  prefix: string;
  core: SSDiskDBClient;
  engine: RespEngine;
  locks: CommandLocks;
  cursors: ScanCursors;
  password?: string;
  /** Set when the connection signed in as an allowed server: is it still allowed? */
  stillAllowed?: () => boolean;
}

export type Handler = (env: CommandEnvironment, ctx: ConnectionContext, args: RespArg[]) => Promise<Reply>;

export interface CommandSpec {
  /** Minimum number of arguments after the command name. */
  min: number;
  /** Maximum number (omit for no limit). */
  max?: number;
  /** May run before AUTH. */
  noAuth?: boolean;
  /** Not allowed inside MULTI (connection/transaction control). */
  noQueue?: boolean;
  /**
   * "key": a write to the key in the first argument, "all": one touching
   * several keys. Others run unlocked; "self" commands lock on their own.
   */
  write?: "key" | "all" | "self";
  handler: Handler;
}

// ---------------------------------------------------------------------------
// Locks
// ---------------------------------------------------------------------------

/**
 * Keeps multi-step commands whole among Redis connections: commands on one key
 * queue behind each other, and EXEC or a multi-key write runs alone. Single
 * engine operations are atomic for every other kind of client too; this covers
 * only commands that need several of them.
 */
export class CommandLocks {
  private active = 0;
  private drained?: () => void;
  private writer?: Promise<void>;
  private keys = new Map<string, Promise<void>>();

  async shared<T>(run: () => Promise<T>): Promise<T> {
    while (this.writer) await this.writer;
    this.active++;
    try {
      return await run();
    } finally {
      if (--this.active === 0) this.drained?.();
    }
  }

  key<T>(name: string, run: () => Promise<T>): Promise<T> {
    return this.shared(async () => {
      const before = this.keys.get(name);
      let release!: () => void;
      const mine = new Promise<void>((resolve) => { release = resolve; });
      const tail = before ? before.then(() => mine) : mine;
      this.keys.set(name, tail);
      await before;
      try {
        return await run();
      } finally {
        release();
        if (this.keys.get(name) === tail) this.keys.delete(name);
      }
    });
  }

  async exclusive<T>(run: () => Promise<T>): Promise<T> {
    const before = this.writer;
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const tail = this.writer = before ? before.then(() => mine) : mine;
    await before;
    if (this.active > 0) await new Promise<void>((resolve) => { this.drained = resolve; });
    this.drained = undefined;
    try {
      return await run();
    } finally {
      if (this.writer === tail) this.writer = undefined;
      release();
    }
  }
}

/**
 * SCAN cursors as the integers many clients insist on. The native cursor is a
 * position in the keyspace; each is remembered under a number, the newest
 * 10,000 at a time, for the keyspace that started it.
 */
export class ScanCursors {
  private last = 0;
  private positions = new Map<string, string>();

  save(prefix: string, position: string): string {
    if (position === "0") return "0";
    const id = String(++this.last);
    this.positions.set(`${prefix}|${id}`, position);
    if (this.positions.size > 10_000) this.positions.delete(this.positions.keys().next().value!);
    return id;
  }

  position(prefix: string, id: string): string {
    if (id === "0") return "0";
    const position = this.positions.get(`${prefix}|${id}`);
    if (position === undefined) throw new CommandError("invalid cursor; start the scan again from 0");
    return position;
  }
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------

export const simpleString = (text: string): Reply => ({ kind: "simple", text });
export const OK = simpleString("OK");

const ERROR_CODES = /^(ERR|WRONGTYPE|NOAUTH|EXECABORT|NOPROTO|WRONGPASS|READONLY) /;

export function error(value: string): Reply {
  return { kind: "error", text: ERROR_CODES.test(value) ? value : `ERR ${value}` };
}

export const integer = (value: number): Reply => ({ kind: "integer", value: Math.trunc(value) });
/** A score: a bulk string in RESP2, a double in RESP3. */
export const double = (value: number): Reply => ({ kind: "double", value });
export const bulk = (value: any): Reply => ({ kind: "bulk", value });
export const nullArray: Reply = { kind: "nullArray" };

/** An array of bulk strings (values that are not strings are sent as JSON). */
export const array = (values: any[]): Reply => ({ kind: "array", items: values.map(bulk) });
export const set = (values: any[]): Reply => ({ kind: "set", items: values.map(bulk) });
/** An array of replies. */
export const list = (items: Reply[]): Reply => ({ kind: "array", items });
export const push = (items: Reply[]): Reply => ({ kind: "push", items });
export const map = (entries: Array<[any, any]>): Reply => ({ kind: "map", entries: entries.map(([name, value]) => [mixed(name), mixed(value)]) });

/** Numbers as integers, arrays as arrays, replies as they are, the rest as bulk strings. */
export function mixed(value: any): Reply {
  if (typeof value === "number") return integer(value);
  if (Array.isArray(value)) return list(value.map(mixed));
  if (value && typeof value === "object" && typeof value.kind === "string" && !Buffer.isBuffer(value)) return value as Reply;
  return bulk(value);
}

export interface Scored { member: string; score: number }

/** Members, or members with scores: flat in RESP2, pairs in RESP3. */
export function scored(entries: Scored[], withScores: boolean, protocol: Protocol): Reply {
  if (!withScores) return array(entries.map((entry) => entry.member));
  if (protocol === 3) return list(entries.map((entry) => list([bulk(entry.member), double(entry.score)])));
  return list(entries.flatMap((entry) => [bulk(entry.member), double(entry.score)]));
}

export function formatDouble(value: number): string {
  return value === Infinity ? "inf" : value === -Infinity ? "-inf" : String(value);
}

/** The bytes a Redis client sees for a stored value. */
export function toBytes(value: any): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string") return Buffer.from(value);
  // Bytes inside a list or set are stored as Buffer's JSON form.
  if (value && value.type === "Buffer" && Array.isArray(value.data)) return Buffer.from(value.data);
  return Buffer.from(JSON.stringify(value) ?? "");
}

export function encodeReply(reply: Reply, protocol: Protocol): Buffer {
  const parts: Buffer[] = [];
  let pending = "";
  const line = (text: string) => { pending += text; };
  const raw = (bytes: Buffer) => {
    if (pending) parts.push(Buffer.from(pending));
    pending = "";
    parts.push(bytes);
  };
  const write = (item: Reply): void => {
    switch (item.kind) {
      case "simple": return line(`+${item.text.replace(/[\r\n]/g, "")}\r\n`);
      case "error": return line(`-${item.text.replace(/[\r\n]/g, " ")}\r\n`);
      case "integer": return line(`:${item.value}\r\n`);
      case "double": {
        const text = formatDouble(item.value);
        return line(protocol === 3 ? `,${text}\r\n` : `$${text.length}\r\n${text}\r\n`);
      }
      case "bulk": {
        if (item.value === undefined || item.value === null) return line(protocol === 3 ? "_\r\n" : "$-1\r\n");
        if (typeof item.value === "string") return line(`$${Buffer.byteLength(item.value)}\r\n${item.value}\r\n`);
        const bytes = toBytes(item.value);
        line(`$${bytes.length}\r\n`);
        raw(bytes);
        return line("\r\n");
      }
      case "nullArray": return line(protocol === 3 ? "_\r\n" : "*-1\r\n");
      case "map":
        line(protocol === 3 ? `%${item.entries.length}\r\n` : `*${item.entries.length * 2}\r\n`);
        for (const [name, value] of item.entries) { write(name); write(value); }
        return;
      case "many":
        for (const child of item.items) write(child);
        return;
      default: {
        const marker = protocol === 2 || item.kind === "array" ? "*" : item.kind === "set" ? "~" : ">";
        line(`${marker}${item.items.length}\r\n`);
        for (const child of item.items) write(child);
      }
    }
  };
  write(reply);
  if (pending) parts.push(Buffer.from(pending));
  return parts.length === 1 ? parts[0] : Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export class CommandError extends Error {}

export function text(arg: RespArg | undefined, what = "argument"): string {
  if (arg === undefined) throw new CommandError("wrong number of arguments");
  if (Buffer.isBuffer(arg)) throw new CommandError(`${what} must be valid UTF-8 text`);
  return arg;
}

/** Keys, hash fields and sorted-set members must be UTF-8 strings. */
export function key(arg: RespArg | undefined): string {
  return text(arg, "binary (non UTF-8) keys and members are not supported;");
}

export function number(arg: RespArg | undefined): number {
  const value = typeof arg === "string" && arg.trim() !== "" ? Number(arg) : Number.NaN;
  if (!Number.isFinite(value)) throw new CommandError("value is not a valid float");
  return value;
}

export function int(arg: RespArg | undefined): number {
  const value = typeof arg === "string" && /^-?\d+$/.test(arg) ? Number(arg) : Number.NaN;
  if (!Number.isSafeInteger(value)) throw new CommandError("value is not an integer or out of range");
  return value;
}

export function count(arg: RespArg | undefined): number {
  const value = int(arg);
  if (value < 0) throw new CommandError("value is out of range, must be positive");
  return value;
}

export function upper(arg: RespArg | undefined): string {
  return typeof arg === "string" ? arg.toUpperCase() : "";
}

/** Score bounds stay strings so "(5", "-inf" and "+inf" reach the native parser. */
export function bound(arg: RespArg | undefined): string {
  return text(arg, "score bound");
}

/** `numkeys key [key ...]` at `at`: the keys and the index after them. */
export function keyList(args: RespArg[], at: number): { keys: string[]; next: number } {
  const size = int(args[at]);
  if (size < 1 || at + size >= args.length) throw new CommandError("syntax error");
  return { keys: args.slice(at + 1, at + 1 + size).map(key), next: at + 1 + size };
}

export function globMatcher(pattern: string | undefined): ((value: string) => boolean) | undefined {
  if (pattern === undefined) return undefined;
  let source = "";
  for (const char of pattern) {
    if (char === "*") source += ".*";
    else if (char === "?") source += ".";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  const regexp = new RegExp(`^${source}$`, "s");
  return (value) => regexp.test(value);
}

/** Decodes one bulk-string argument: UTF-8 text when it round-trips exactly, else raw bytes. */
export function decodeArg(bytes: Buffer): RespArg {
  let ascii = true;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] > 0x7f) {
      ascii = false;
      break;
    }
  }
  if (ascii) return bytes.toString("latin1");
  const value = bytes.toString("utf8");
  return Buffer.byteLength(value, "utf8") === bytes.length && Buffer.from(value, "utf8").equals(bytes) ? value : Buffer.from(bytes);
}
