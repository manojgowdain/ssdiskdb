/**
 * Redis-compatible command layer (RESP2 and RESP3).
 *
 * Every command is translated into native SSDiskDB operations; there is no
 * second storage engine. The table below is the single source of truth for
 * what is supported: SUPPORTED_COMMANDS is exported for documentation and
 * for `ssdiskdb migrate commands`, and anything else answers
 * "ERR unknown command" and is counted in stats().unsupportedCommands.
 *
 * Differences from Redis that clients can observe are documented in
 * docs "Redis compatibility"; the important ones:
 *   - MULTI/EXEC, WATCH and multi-key commands are isolated from other Redis
 *     connections, not from native, HTTP or gRPC callers.
 *   - HSCAN/SSCAN/ZSCAN return the whole collection in one reply.
 *   - Only database 0 exists. No Lua, consumer groups or cluster commands.
 */
import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import type { SSDiskDBClient } from "../index.ts";
import { authenticateRemote } from "../auth.ts";
import { scopedClient, serverNamespacePrefix } from "../namespace.ts";
import { COLLECTION_COMMANDS } from "./collections.ts";
import type { CommandEnvironment, CommandSpec, ConnectionContext, Handler, Reply, RespArg } from "./protocol.ts";
import {
  CommandError, OK, array, bound, bulk, double, error, globMatcher, int, integer, key, list, map, mixed, nullArray, push, scored, set, simpleString, text,
  toBytes, upper
} from "./protocol.ts";

export { decodeArg } from "./protocol.ts";
export type { CommandEnvironment, ConnectionContext, RespArg } from "./protocol.ts";

/** Parses [MATCH pattern] [COUNT n] [TYPE t] after a SCAN-family cursor. */
function scanOptions(args: RespArg[], allowType: boolean): { match?: string; count?: number; type?: string } {
  const options: { match?: string; count?: number; type?: string } = {};
  for (let i = 0; i < args.length; i += 2) {
    const word = upper(args[i]);
    if (i + 1 >= args.length) throw new CommandError("syntax error");
    if (word === "MATCH") options.match = text(args[i + 1]);
    else if (word === "COUNT") {
      options.count = int(args[i + 1]);
      if (options.count < 1) throw new CommandError("syntax error");
    } else if (word === "TYPE" && allowType) options.type = text(args[i + 1]).toLowerCase();
    else throw new CommandError("syntax error");
  }
  return options;
}

function scoreRangeOptions(args: RespArg[]): { withScores?: boolean; offset?: number; count?: number } {
  const options: { withScores?: boolean; offset?: number; count?: number } = {};
  for (let i = 0; i < args.length; i++) {
    const word = upper(args[i]);
    if (word === "WITHSCORES") options.withScores = true;
    else if (word === "LIMIT" && i + 2 < args.length) {
      options.offset = int(args[++i]);
      options.count = int(args[++i]);
    } else throw new CommandError("syntax error");
  }
  return options;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const SERVER_INFO = { server: "ssdiskdb", redisVersion: "7.0.0" };

async function respSet(db: SSDiskDBClient, args: RespArg[]): Promise<Reply> {
  const [rawKey, value, ...flags] = args;
  const options: { ttl?: number; nx?: boolean; xx?: boolean; keepTtl?: boolean; get?: boolean } = {};
  let expiry = false;
  for (let i = 0; i < flags.length; i++) {
    const flag = upper(flags[i]);
    if (flag === "NX" && !options.xx) options.nx = true;
    else if (flag === "XX" && !options.nx) options.xx = true;
    else if (flag === "GET") options.get = true;
    else if (flag === "KEEPTTL" && !expiry) options.keepTtl = true;
    else if (["EX", "PX", "EXAT", "PXAT"].includes(flag) && !expiry && !options.keepTtl && i + 1 < flags.length) {
      const amount = flags[++i];
      if (typeof amount !== "string" || !/^[1-9]\d*$/.test(amount) || !Number.isSafeInteger(Number(amount) * 1000)) {
        return error("invalid expire time in 'set' command");
      }
      const ms = flag.startsWith("EX") ? Number(amount) * 1000 : Number(amount);
      // A moment already past still has to replace the value, so keep it for 1 ms.
      options.ttl = flag.endsWith("AT") ? Math.max(1, ms - Date.now()) : ms;
      expiry = true;
    } else {
      return error("syntax error");
    }
  }
  const result = await db.set(key(rawKey), value, options);
  if (options.get) return bulk(result);
  return result === 0 ? bulk(null) : OK;
}

async function zrangeGeneric({ db }: CommandEnvironment, ctx: ConnectionContext, args: RespArg[], reverse: boolean): Promise<Reply> {
  const name = key(args[0]);
  let byScore = false;
  let rev = reverse;
  let withScores = false;
  let offset: number | undefined;
  let count: number | undefined;
  for (let i = 3; i < args.length; i++) {
    const word = upper(args[i]);
    if (word === "WITHSCORES") withScores = true;
    else if (word === "BYSCORE" && !reverse) byScore = true;
    else if (word === "REV" && !reverse) rev = true;
    else if (word === "LIMIT" && i + 2 < args.length) {
      offset = int(args[++i]);
      count = int(args[++i]);
    } else if (word === "BYLEX") throw new CommandError("BYLEX is not supported");
    else throw new CommandError("syntax error");
  }
  if (byScore) {
    const options = { withScores, offset, count };
    const result = rev
      ? await db.zrevrangebyscore(name, bound(args[1]), bound(args[2]), options)
      : await db.zrangebyscore(name, bound(args[1]), bound(args[2]), options);
    return scoredReply(result, withScores, ctx);
  }
  if (offset !== undefined) throw new CommandError("syntax error, LIMIT is only supported in combination with either BYSCORE or BYLEX");
  const result = rev
    ? await db.zrevrange(name, int(args[1]), int(args[2]), { withScores })
    : await db.zrange(name, int(args[1]), int(args[2]), { withScores });
  return scoredReply(result, withScores, ctx);
}

/** A native range answer: members, or with `withScores` members and scores. */
function scoredReply(result: any[], withScores: boolean, ctx: ConnectionContext): Reply {
  return withScores ? scored(result, true, ctx.protocol) : array(result);
}

/** HSCAN/SSCAN/ZSCAN: the whole (MATCH-filtered) collection, cursor "0". */
function collectionScan(read: (db: SSDiskDBClient, name: string) => Promise<Array<[string, any] | string>>): Handler {
  return async ({ db }, _ctx, args) => {
    const { match } = scanOptions(args.slice(2), false);
    const matcher = globMatcher(match);
    const items = await read(db, key(args[0]));
    const flat: any[] = [];
    for (const item of items) {
      const name = Array.isArray(item) ? item[0] : item;
      if (matcher && !matcher(String(name))) continue;
      if (Array.isArray(item)) flat.push(item[0], item[1]);
      else flat.push(item);
    }
    return list([bulk("0"), array(flat)]);
  };
}

function passwordMatches(expected: string | undefined, supplied: RespArg | undefined): boolean {
  if (!expected || typeof supplied !== "string") return false;
  const a = crypto.createHash("sha256").update(expected).digest();
  const b = crypto.createHash("sha256").update(supplied).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Signs a connection in. The listener's password opens the main keyspace. A
 * server ID and its API key, as in an ssdiskdb:// URL, open that server's
 * namespace: the keys its native remote client sees.
 */
function signIn(env: CommandEnvironment, ctx: ConnectionContext, username: string | undefined, supplied: RespArg | undefined): boolean {
  const secret = typeof supplied === "string" ? supplied : "";
  if (username && username !== "default") {
    // A named user is a server ID: the listener password belongs to "default" only.
    const identify = () => authenticateRemote(env.core, ctx.remoteAddress, username, secret);
    const server = identify();
    if (server) {
      env.db = scopedClient(env.core, server.address);
      env.prefix = serverNamespacePrefix(server.address);
      // Looking the server up again on every command would cost more than most commands.
      let checkedAt = Date.now();
      env.stillAllowed = () => {
        if (Date.now() - checkedAt < 1000) return true;
        checkedAt = Date.now();
        return identify()?.address === server.address;
      };
      return ctx.authenticated = true;
    }
    return false;
  }
  if (!passwordMatches(env.password, supplied)) return false;
  env.db = env.core;
  env.prefix = "";
  env.stillAllowed = undefined;
  return ctx.authenticated = true;
}

const NOT_IN_TRANSACTION = new Set(["SUBSCRIBE", "PSUBSCRIBE", "UNSUBSCRIBE", "PUNSUBSCRIBE", "AUTH", "HELLO"]);
const WRONG_PASSWORD = "WRONGPASS invalid username-password pair or user is disabled.";

/** SUBSCRIBE and PSUBSCRIBE. Channels live in the connection's namespace, like keys. */
function subscribe(byPattern: boolean): Handler {
  return async (env, ctx, args) => {
    const word = byPattern ? "psubscribe" : "subscribe";
    const open = byPattern ? ctx.patterns : ctx.channels;
    const { prefix } = env;
    const local = (channel: string) => channel.slice(prefix.length);
    const replies: Reply[] = [];
    for (const arg of args) {
      const name = text(arg, "channel names");
      if (!open.has(name)) {
        const deliver = (parts: string[]) => {
          if (env.stillAllowed?.() !== false) ctx.push(push(parts.map(bulk)));
        };
        open.set(name, byPattern
          ? await env.core.psubscribe(prefix + name, (channel, message) => deliver(["pmessage", name, local(channel), message]))
          : await env.core.subscribe(prefix + name, (message) => deliver(["message", name, message])));
      }
      replies.push(push([bulk(word), bulk(name), integer(ctx.channels.size + ctx.patterns.size)]));
    }
    return { kind: "many", items: replies };
  };
}

function unsubscribe(byPattern: boolean): Handler {
  return async (_env, ctx, args) => {
    const word = byPattern ? "punsubscribe" : "unsubscribe";
    const open = byPattern ? ctx.patterns : ctx.channels;
    const names: Array<string | null> = args.length > 0 ? args.map((arg) => text(arg)) : [...open.keys()];
    if (names.length === 0) names.push(null);
    return {
      kind: "many",
      items: names.map((name) => {
        if (name !== null) {
          open.get(name)?.unsubscribe();
          open.delete(name);
        }
        return push([bulk(word), bulk(name), integer(ctx.channels.size + ctx.patterns.size)]);
      })
    };
  };
}

/** Ends every subscription of a connection that closed or reset. */
export function endSubscriptions(ctx: ConnectionContext): void {
  for (const open of [ctx.channels, ctx.patterns]) {
    for (const subscription of open.values()) subscription.unsubscribe();
    open.clear();
  }
}

/** What a connection may do in RESP2 once it has subscribed; RESP3 has no such limit. */
const WHILE_SUBSCRIBED = new Set(["SUBSCRIBE", "PSUBSCRIBE", "UNSUBSCRIBE", "PUNSUBSCRIBE", "PING", "QUIT", "RESET"]);

/** True settings a client may ask for; anything else is an empty answer. */
const CONFIG: Record<string, string> = { databases: "1", maxmemory: "0", "maxmemory-policy": "noeviction" };

const COMMANDS: Record<string, CommandSpec> = {
  ...COLLECTION_COMMANDS,

  // Connection
  PING: {
    min: 0, max: 1,
    handler: async (_e, ctx, args) => ctx.protocol === 2 && ctx.channels.size + ctx.patterns.size > 0
      ? array(["pong", args[0] ?? ""])
      : args.length ? bulk(args[0]) : simpleString("PONG")
  },
  ECHO: { min: 1, max: 1, handler: async (_e, _c, args) => bulk(args[0]) },
  QUIT: { min: 0, noAuth: true, noQueue: true, handler: async () => OK },
  RESET: {
    min: 0, max: 0, noAuth: true, noQueue: true,
    handler: async (env, ctx) => {
      endSubscriptions(ctx);
      ctx.queue = undefined;
      ctx.queueFailed = false;
      ctx.watched.clear();
      ctx.protocol = 2;
      ctx.name = undefined;
      ctx.authenticated = !env.password;
      env.db = env.core;
      env.prefix = "";
      env.stillAllowed = undefined;
      return simpleString("RESET");
    }
  },
  SELECT: { min: 1, max: 1, handler: async (_e, _c, args) => args[0] === "0" ? OK : error("DB index is out of range") },
  AUTH: {
    min: 1, max: 2, noAuth: true, noQueue: true,
    handler: async (env, ctx, args) => {
      const username = args.length === 2 ? text(args[0]) : undefined;
      if (!env.password && (!username || username === "default")) return error("AUTH called without any password configured for the default user");
      return signIn(env, ctx, username, args[args.length - 1]) ? OK : error(WRONG_PASSWORD);
    }
  },
  HELLO: {
    min: 0, noAuth: true, noQueue: true,
    handler: async (env, ctx, args) => {
      if (args.length > 0 && args[0] !== "2" && args[0] !== "3") return error("NOPROTO unsupported protocol version");
      let name = ctx.name;
      for (let i = 1; i < args.length; i++) {
        const word = upper(args[i]);
        if (word === "AUTH" && i + 2 < args.length) {
          const username = text(args[i + 1]);
          // Clients send "default" with any password when the server needs none.
          const open = !env.password && username === "default";
          if (!open && !signIn(env, ctx, username, args[i + 2])) return error(WRONG_PASSWORD);
          i += 2;
        } else if (word === "SETNAME" && i + 1 < args.length) {
          name = text(args[++i]);
        } else {
          return error("syntax error");
        }
      }
      if (!ctx.authenticated) return error("NOAUTH HELLO must be called with the client already authenticated, otherwise the HELLO <proto> AUTH <user> <pass> option can be used to authenticate the client and select the RESP protocol version at the same time");
      ctx.name = name;
      if (args.length > 0) ctx.protocol = args[0] === "3" ? 3 : 2;
      return map([["server", SERVER_INFO.server], ["version", SERVER_INFO.redisVersion], ["proto", ctx.protocol], ["id", ctx.id], ["mode", "standalone"], ["role", "master"], ["modules", []]]);
    }
  },
  CLIENT: {
    min: 1,
    handler: async (_e, ctx, args) => {
      const sub = upper(args[0]);
      if (sub === "SETINFO" && args.length === 3) {
        const attribute = upper(args[1]);
        if (attribute === "LIB-NAME") ctx.libName = text(args[2]);
        else if (attribute === "LIB-VER") ctx.libVersion = text(args[2]);
        else return error("Unrecognized option");
        return OK;
      }
      if (sub === "SETNAME" && args.length === 2) {
        ctx.name = text(args[1]);
        return OK;
      }
      if (sub === "GETNAME") return bulk(ctx.name ?? null);
      if (sub === "ID") return integer(ctx.id);
      if (sub === "INFO") return bulk(`id=${ctx.id} name=${ctx.name ?? ""} db=0 lib-name=${ctx.libName ?? ""} lib-ver=${ctx.libVersion ?? ""}\n`);
      if (sub === "NO-EVICT" || sub === "NO-TOUCH") return OK;
      if (sub === "LIST") return bulk(`id=${ctx.id} name=${ctx.name ?? ""} db=0\n`);
      return error(`CLIENT ${sub} is not supported`);
    }
  },
  INFO: {
    min: 0,
    handler: async ({ db }, _c, args) => {
      const section = (typeof args[0] === "string" ? args[0] : "default").toLowerCase();
      const lines = [
        "# Server", `redis_version:${SERVER_INFO.redisVersion}`, "redis_mode:standalone", "ssdiskdb:1", `process_id:${process.pid}`, "",
        "# Persistence", "loading:0", ""
      ];
      if (["keyspace", "all", "everything"].includes(section)) lines.push("# Keyspace", `db0:keys=${await db.dbsize()},expires=0,avg_ttl=0`, "");
      return bulk(lines.join("\r\n"));
    }
  },
  COMMAND: {
    min: 0,
    handler: async (_e, _c, args) => {
      const sub = upper(args[0]);
      if (sub === "COUNT") return integer(SUPPORTED_COMMANDS.length);
      if (sub === "LIST") return array([...SUPPORTED_COMMANDS].map((name) => name.toLowerCase()));
      if (sub === "INFO") return list(args.slice(1).map(() => bulk(null)));
      if (sub === "DOCS") return map([]);
      return array([]);
    }
  },
  CONFIG: {
    min: 1,
    handler: async (_e, _c, args) => {
      if (upper(args[0]) !== "GET" || args.length < 2) return error("CONFIG supports only GET; settings are fixed when the server starts");
      const wanted = args.slice(1).map((arg) => globMatcher(text(arg).toLowerCase())!);
      return map(Object.entries(CONFIG).filter(([name]) => wanted.some((matches) => matches(name))));
    }
  },
  TIME: { min: 0, max: 0, handler: async () => { const now = Date.now(); return mixed([String(Math.floor(now / 1000)), String((now % 1000) * 1000)]); } },
  DBSIZE: { min: 0, max: 0, handler: async ({ db }) => integer(await db.dbsize()) },
  FLUSHDB: { min: 0, max: 1, write: "all", handler: async ({ db }) => { await db.flush(); return OK; } },
  FLUSHALL: { min: 0, max: 1, write: "all", handler: async ({ db }) => { await db.flush(); return OK; } },

  // Transactions (per connection)
  MULTI: {
    min: 0, max: 0, noQueue: true,
    handler: async (_e, ctx) => {
      if (ctx.queue) return error("MULTI calls can not be nested");
      ctx.queue = [];
      ctx.queueFailed = false;
      return OK;
    }
  },
  EXEC: {
    min: 0, max: 0, noQueue: true,
    handler: async (env, ctx) => {
      if (!ctx.queue) return error("EXEC without MULTI");
      const queue = ctx.queue;
      const failed = ctx.queueFailed;
      const watched = [...ctx.watched];
      ctx.queue = undefined;
      ctx.queueFailed = false;
      ctx.watched.clear();
      if (failed) return error("EXECABORT Transaction discarded because of previous errors.");
      return env.locks.exclusive(async () => {
        for (const [name, before] of watched) if (await env.engine.fingerprint(name) !== before) return nullArray;
        ctx.executing = true;
        try {
          const replies: Reply[] = [];
          for (const command of queue) replies.push(await runCommand(env, ctx, command));
          return list(replies);
        } finally {
          ctx.executing = false;
        }
      });
    }
  },
  DISCARD: {
    min: 0, max: 0, noQueue: true,
    handler: async (_e, ctx) => {
      if (!ctx.queue) return error("DISCARD without MULTI");
      ctx.queue = undefined;
      ctx.queueFailed = false;
      ctx.watched.clear();
      return OK;
    }
  },
  WATCH: {
    min: 1, noQueue: true,
    handler: async ({ engine, prefix, locks }, ctx, args) => {
      if (ctx.queue) return error("WATCH inside MULTI is not allowed");
      await locks.exclusive(async () => {
        for (const arg of args) {
          const name = prefix + key(arg);
          if (!ctx.watched.has(name)) ctx.watched.set(name, await engine.fingerprint(name));
        }
      });
      return OK;
    }
  },
  UNWATCH: { min: 0, max: 0, handler: async (_e, ctx) => { ctx.watched.clear(); return OK; } },

  // Keys
  DEL: { min: 1, write: "all", handler: async ({ db }, _c, args) => { let n = 0; for (const k of args) n += await db.del(key(k)); return integer(n); } },
  UNLINK: { min: 1, write: "all", handler: async ({ db }, _c, args) => { let n = 0; for (const k of args) n += await db.unlink(key(k)); return integer(n); } },
  EXISTS: { min: 1, handler: async ({ db }, _c, args) => { let n = 0; for (const k of args) if (await db.exists(key(k))) n++; return integer(n); } },
  TYPE: { min: 1, max: 1, handler: async ({ db }, _c, args) => simpleString(await db.type(key(args[0]))) },
  TTL: {
    min: 1, max: 1,
    handler: async ({ db }, _c, args) => {
      const remaining = await db.ttl(key(args[0]));
      return integer(remaining < 0 ? remaining : Math.round(remaining / 1000));
    }
  },
  PTTL: { min: 1, max: 1, handler: async ({ db }, _c, args) => integer(await db.pttl(key(args[0]))) },
  PERSIST: { min: 1, max: 1, write: "key", handler: async ({ db }, _c, args) => integer(await db.persist(key(args[0])) ? 1 : 0) },
  RENAME: { min: 2, max: 2, write: "all", handler: async ({ db }, _c, args) => { await db.rename(key(args[0]), key(args[1])); return OK; } },
  RENAMENX: { min: 2, max: 2, write: "all", handler: async ({ db }, _c, args) => integer(await db.renamenx(key(args[0]), key(args[1])) ? 1 : 0) },
  KEYS: { min: 1, max: 1, handler: async ({ db }, _c, args) => array(await db.keys(text(args[0]))) },
  RANDOMKEY: { min: 0, max: 0, handler: async ({ db }) => bulk(await db.randomkey()) },
  SCAN: {
    min: 1,
    handler: async ({ db, cursors, prefix }, _c, args) => {
      const options = scanOptions(args.slice(1), true);
      const result = await db.scanKeys({ cursor: cursors.position(prefix, text(args[0])), ...options });
      return list([bulk(cursors.save(prefix, result.cursor)), array(result.keys)]);
    }
  },

  // Strings
  GET: { min: 1, max: 1, handler: async ({ db }, _c, args) => bulk(await db.get(key(args[0]))) },
  SET: { min: 2, write: "key", handler: async ({ db }, _c, args) => respSet(db, args) },
  SETNX: { min: 2, max: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.setnx(key(args[0]), args[1])) },
  SETEX: {
    min: 3, max: 3, write: "key",
    handler: async ({ db }, _c, args) => {
      const seconds = int(args[1]);
      if (seconds <= 0) return error("invalid expire time in 'setex' command");
      await db.set(key(args[0]), args[2], { ttl: seconds * 1000 });
      return OK;
    }
  },
  PSETEX: {
    min: 3, max: 3, write: "key",
    handler: async ({ db }, _c, args) => {
      const ms = int(args[1]);
      if (ms <= 0) return error("invalid expire time in 'psetex' command");
      await db.set(key(args[0]), args[2], { ttl: ms });
      return OK;
    }
  },
  GETSET: { min: 2, max: 2, write: "key", handler: async ({ db }, _c, args) => bulk(await db.getset(key(args[0]), args[1])) },
  MGET: { min: 1, handler: async ({ db }, _c, args) => array(await db.mget(args.map(key))) },
  MSET: {
    min: 2, write: "all",
    handler: async ({ db }, _c, args) => {
      if (args.length % 2 !== 0) return error("wrong number of arguments for 'mset' command");
      const entries: Array<[string, RespArg]> = [];
      for (let i = 0; i < args.length; i += 2) entries.push([key(args[i]), args[i + 1]]);
      await db.mset(entries);
      return OK;
    }
  },
  MSETNX: {
    min: 2, write: "all",
    handler: async ({ db }, _c, args) => {
      if (args.length % 2 !== 0) return error("wrong number of arguments for 'msetnx' command");
      const entries: Array<[string, RespArg]> = [];
      for (let i = 0; i < args.length; i += 2) entries.push([key(args[i]), args[i + 1]]);
      return integer(await db.msetnx(entries));
    }
  },
  INCR: { min: 1, max: 1, write: "key", handler: async ({ db }, _c, args) => integer(await db.incr(key(args[0]), 1)) },
  DECR: { min: 1, max: 1, write: "key", handler: async ({ db }, _c, args) => integer(await db.decr(key(args[0]), 1)) },
  INCRBY: { min: 2, max: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.incrby(key(args[0]), int(args[1]))) },
  DECRBY: { min: 2, max: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.decrby(key(args[0]), int(args[1]))) },

  // Hashes
  HGET: { min: 2, max: 2, handler: async ({ db }, _c, args) => bulk(await db.hget(key(args[0]), key(args[1]))) },
  HMGET: { min: 2, handler: async ({ db }, _c, args) => array(await db.hmget(key(args[0]), args.slice(1).map(key))) },
  HGETALL: { min: 1, max: 1, handler: async ({ db }, _c, args) => map(Object.entries(await db.hgetall(key(args[0]))).map(([field, value]) => [field, bulk(value)])) },
  HDEL: { min: 2, write: "key", handler: async ({ db }, _c, args) => { let n = 0; for (const f of args.slice(1)) n += await db.hdel(key(args[0]), key(f)); return integer(n); } },
  HLEN: { min: 1, max: 1, handler: async ({ db }, _c, args) => integer(await db.hlen(key(args[0]))) },
  HEXISTS: { min: 2, max: 2, handler: async ({ db }, _c, args) => integer(await db.hexists(key(args[0]), key(args[1])) ? 1 : 0) },
  HKEYS: { min: 1, max: 1, handler: async ({ db }, _c, args) => array(await db.hkeys(key(args[0]))) },
  HVALS: { min: 1, max: 1, handler: async ({ db }, _c, args) => array(await db.hvals(key(args[0]))) },
  HSCAN: { min: 2, handler: collectionScan(async (db, name) => Object.entries(await db.hgetall(name))) },

  // Lists
  LPUSH: { min: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.lpush(key(args[0]), args.slice(1))) },
  RPUSH: { min: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.rpush(key(args[0]), args.slice(1))) },
  LRANGE: { min: 3, max: 3, handler: async ({ db }, _c, args) => array(await db.lrange(key(args[0]), int(args[1]), int(args[2]))) },
  LLEN: { min: 1, max: 1, handler: async ({ db }, _c, args) => integer(await db.llen(key(args[0]))) },
  LINDEX: { min: 2, max: 2, handler: async ({ db }, _c, args) => bulk(await db.lindex(key(args[0]), int(args[1]))) },

  // Sets
  SADD: { min: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.sadd(key(args[0]), args.slice(1))) },
  SREM: { min: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.srem(key(args[0]), args.slice(1))) },
  SMEMBERS: { min: 1, max: 1, handler: async ({ db }, _c, args) => set(await db.smembers(key(args[0]))) },
  SISMEMBER: { min: 2, max: 2, handler: async ({ db }, _c, args) => integer(await db.sismember(key(args[0]), args[1]) ? 1 : 0) },
  SCARD: { min: 1, max: 1, handler: async ({ db }, _c, args) => integer(await db.scard(key(args[0]))) },
  SSCAN: { min: 2, handler: collectionScan(async (db, name) => (await db.smembers(name)).map((member: any) => typeof member === "string" ? member : toBytes(member).toString("utf8"))) },

  // Sorted sets
  ZREM: { min: 2, write: "key", handler: async ({ db }, _c, args) => { let n = 0; for (const m of args.slice(1)) n += await db.zrem(key(args[0]), key(m)); return integer(n); } },
  ZSCORE: { min: 2, max: 2, handler: async ({ db }, _c, args) => { const value = await db.zscore(key(args[0]), key(args[1])); return value === undefined ? bulk(null) : double(value); } },
  ZRANK: { min: 2, max: 2, handler: async ({ db }, _c, args) => { const r = await db.zrank(key(args[0]), key(args[1])); return r === undefined ? bulk(null) : integer(r); } },
  ZREVRANK: { min: 2, max: 2, handler: async ({ db }, _c, args) => { const r = await db.zrevrank(key(args[0]), key(args[1])); return r === undefined ? bulk(null) : integer(r); } },
  ZCARD: { min: 1, max: 1, handler: async ({ db }, _c, args) => integer(await db.zcard(key(args[0]))) },
  ZCOUNT: { min: 3, max: 3, handler: async ({ db }, _c, args) => integer(await db.zcount(key(args[0]), bound(args[1]), bound(args[2]))) },
  ZRANGE: { min: 3, handler: async (env, ctx, args) => zrangeGeneric(env, ctx, args, false) },
  ZREVRANGE: { min: 3, max: 4, handler: async (env, ctx, args) => zrangeGeneric(env, ctx, args, true) },
  ZRANGEBYSCORE: {
    min: 3,
    handler: async ({ db }, ctx, args) => {
      const options = scoreRangeOptions(args.slice(3));
      return scoredReply(await db.zrangebyscore(key(args[0]), bound(args[1]), bound(args[2]), options), Boolean(options.withScores), ctx);
    }
  },
  ZREVRANGEBYSCORE: {
    min: 3,
    handler: async ({ db }, ctx, args) => {
      const options = scoreRangeOptions(args.slice(3));
      return scoredReply(await db.zrevrangebyscore(key(args[0]), bound(args[1]), bound(args[2]), options), Boolean(options.withScores), ctx);
    }
  },
  ZREMRANGEBYSCORE: { min: 3, max: 3, write: "key", handler: async ({ db }, _c, args) => integer(await db.zremrangebyscore(key(args[0]), bound(args[1]), bound(args[2]))) },
  ZSCAN: { min: 2, handler: collectionScan(async (db, name) => (await db.zrange(name, 0, -1, { withScores: true })).map((entry) => [entry.member, String(entry.score)] as [string, string])) },

  // Pub/Sub
  PUBLISH: { min: 2, max: 2, handler: async ({ core, prefix }, _c, args) => integer(await core.publish(prefix + text(args[0]), text(args[1], "Pub/Sub messages"))) },
  SUBSCRIBE: { min: 1, noQueue: true, handler: subscribe(false) },
  PSUBSCRIBE: { min: 1, noQueue: true, handler: subscribe(true) },
  UNSUBSCRIBE: { min: 0, noQueue: true, handler: unsubscribe(false) },
  PUNSUBSCRIBE: { min: 0, noQueue: true, handler: unsubscribe(true) },
  PUBSUB: {
    min: 1,
    handler: async ({ core, prefix }, _c, args) => {
      const sub = upper(args[0]);
      if (sub === "CHANNELS") return array((await core.pubsubChannels(`${prefix}${args.length > 1 ? text(args[1]) : "*"}`)).map((channel) => channel.slice(prefix.length)));
      if (sub === "NUMSUB") {
        const counts: Reply[] = [];
        for (const channel of args.slice(1)) counts.push(bulk(channel), integer(await core.pubsubNumsub(prefix + text(channel))));
        return list(counts);
      }
      return error(`PUBSUB ${sub} is not supported`);
    }
  }
};

/** Every Redis command this server implements, upper-case, sorted. */
export const SUPPORTED_COMMANDS: readonly string[] = Object.keys(COMMANDS).sort();

export function isSupportedCommand(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(COMMANDS, name.toUpperCase());
}

async function runCommand(env: CommandEnvironment, ctx: ConnectionContext, command: RespArg[]): Promise<Reply> {
  const name = upper(command[0]);
  const spec = COMMANDS[name];
  const args = command.slice(1);
  if (!spec) return error(`unknown command '${typeof command[0] === "string" ? command[0] : "?"}'`);
  if (args.length < spec.min || (spec.max !== undefined && args.length > spec.max)) {
    return error(`wrong number of arguments for '${name.toLowerCase()}' command`);
  }
  try {
    const run = () => spec.handler(env, ctx, args);
    if (ctx.executing || !spec.write || spec.write === "self") return await (ctx.executing || spec.write || spec.noQueue ? run() : env.locks.shared(run));
    return await (spec.write === "all" ? env.locks.exclusive(run) : env.locks.key(env.prefix + key(args[0]), run));
  } catch (err: any) {
    return error(err?.message || "operation failed");
  }
}

/** Runs one command for a connection: authentication, MULTI queueing, dispatch. */
export async function dispatch(env: CommandEnvironment, ctx: ConnectionContext, command: RespArg[]): Promise<Reply> {
  const name = upper(command[0]);
  const spec = COMMANDS[name];
  if (ctx.authenticated && env.stillAllowed?.() === false) ctx.authenticated = false;
  if (!ctx.authenticated && !spec?.noAuth) return error("NOAUTH Authentication required.");
  if (ctx.protocol === 2 && ctx.channels.size + ctx.patterns.size > 0 && !WHILE_SUBSCRIBED.has(name)) {
    return error(`Can't execute '${name.toLowerCase()}': only (P)SUBSCRIBE / (P)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context`);
  }
  if (!spec) {
    if (ctx.queue) ctx.queueFailed = true;
    (env.db as any).recordUnsupportedCommand?.(name || "?");
    return error(`unknown command '${typeof command[0] === "string" ? command[0] : "?"}'`);
  }
  if (ctx.queue && NOT_IN_TRANSACTION.has(name)) {
    ctx.queueFailed = true;
    return error("Command not allowed inside a transaction");
  }
  if (ctx.queue && !spec.noQueue) {
    const args = command.length - 1;
    if (args < spec.min || (spec.max !== undefined && args > spec.max)) {
      ctx.queueFailed = true;
      return error(`wrong number of arguments for '${name.toLowerCase()}' command`);
    }
    ctx.queue.push(command);
    return simpleString("QUEUED");
  }
  return runCommand(env, ctx, command);
}
