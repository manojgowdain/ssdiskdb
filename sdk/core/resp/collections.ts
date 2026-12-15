/**
 * Redis commands that have no single native counterpart: they read and edit a
 * string, list, set, sorted set, stream or geo set in one step under its lock.
 */
import { Buffer } from "node:buffer";
import type { CommandEnvironment, CommandSpec, ConnectionContext, Handler, Reply, RespArg, Scored } from "./protocol.ts";
import {
  CommandError, OK, array, bulk, count, decodeArg, double, error, int, integer, key, keyList, list, map, nullArray,
  number, scored, set, text, toBytes, upper
} from "./protocol.ts";

type Env = CommandEnvironment;

const syntaxError = () => new CommandError("syntax error");
const same = (stored: any, arg: RespArg) => typeof stored === "string" && typeof arg === "string" ? stored === arg : toBytes(stored).equals(toBytes(arg));
const memberId = (value: any) => toBytes(value).toString("latin1");

/** Redis index pair to a slice: negatives count from the end, out of range clamps. */
function slice<T>(items: T[], start: number, stop: number): T[] {
  const from = Math.max(0, start < 0 ? items.length + start : start);
  const to = stop < 0 ? items.length + stop : stop;
  return to < from ? [] : items.slice(from, to + 1);
}

function pick<T>(items: T[], amount: number): T[] {
  if (amount < 0) return items.length === 0 ? [] : Array.from({ length: -amount }, () => items[Math.floor(Math.random() * items.length)]);
  const pool = [...items];
  const size = Math.min(amount, pool.length);
  for (let i = 0; i < size; i++) {
    const j = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, size);
}

// ---------------------------------------------------------------------------
// Blocking
// ---------------------------------------------------------------------------

/**
 * Tries `attempt` now and after each write to one of `names`, until it answers,
 * the timeout (seconds, 0 = none) ends or the client leaves. Inside EXEC it
 * never waits, as in Redis.
 */
async function blocking(env: Env, ctx: ConnectionContext, kind: "l" | "z" | "x", names: string[], timeoutMs: number, attempt: () => Promise<Reply | undefined>): Promise<Reply> {
  if (ctx.executing) return await attempt() ?? nullArray;
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  while (!ctx.signal.aborted) {
    // Listen before looking, so a write between the two is not missed. The
    // one-second cap catches keys that appear by RENAME or a restore.
    const write = env.engine.nextWrite(kind, names.map((name) => env.prefix + name), Math.min(1000, deadline - Date.now()), ctx.signal);
    try {
      const reply = await attempt();
      if (reply) return reply;
      if (Date.now() >= deadline) break;
      await write.done;
    } finally {
      write.cancel();
    }
  }
  return nullArray;
}

function timeout(arg: RespArg): number {
  const seconds = number(arg);
  if (seconds < 0) throw new CommandError("timeout is negative");
  return seconds * 1000;
}

const exclusively = <T>(env: Env, ctx: ConnectionContext, run: () => Promise<T>): Promise<T> => ctx.executing ? run() : env.locks.exclusive(run);

// ---------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------

const strings: Record<string, CommandSpec> = {
  APPEND: {
    min: 2, max: 2, write: "key",
    handler: ({ engine, prefix }, _c, args) => engine.editCollection("s", prefix + key(args[0]), (current) => {
      const value = Buffer.concat([current === undefined ? Buffer.alloc(0) : toBytes(current), toBytes(args[1])]);
      return { value: decodeArg(value), result: integer(value.length) };
    })
  },
  STRLEN: { min: 1, max: 1, handler: async ({ db }, _c, args) => { const value = await db.get(key(args[0])); return integer(value === undefined ? 0 : toBytes(value).length); } },
  GETDEL: {
    min: 1, max: 1, write: "key",
    handler: ({ engine, prefix }, _c, args) => engine.editCollection("s", prefix + key(args[0]), (current) => ({ value: undefined, result: bulk(current) }))
  },
  GETEX: {
    min: 1, max: 3, write: "key",
    handler: async ({ db }, _c, args) => {
      const name = key(args[0]);
      const option = upper(args[1]);
      const value = await db.get(name);
      if (args.length === 1) return bulk(value);
      if (option === "PERSIST" && args.length === 2) {
        if (value !== undefined) await db.persist(name);
        return bulk(value);
      }
      if (!["EX", "PX", "EXAT", "PXAT"].includes(option) || args.length !== 3) throw syntaxError();
      const amount = int(args[2]);
      if (amount <= 0) return error("invalid expire time in 'getex' command");
      const ms = option.startsWith("EX") ? amount * 1000 : amount;
      if (value !== undefined) await db.expireat(name, option.endsWith("AT") ? ms : Date.now() + ms);
      return bulk(value);
    }
  },
  GETRANGE: {
    min: 3, max: 3,
    handler: async ({ db }, _c, args) => {
      const value = await db.get(key(args[0]));
      const bytes = value === undefined ? Buffer.alloc(0) : toBytes(value);
      const start = int(args[1]);
      const stop = int(args[2]);
      const from = Math.max(0, start < 0 ? bytes.length + start : start);
      const to = stop < 0 ? bytes.length + stop : stop;
      return bulk(to < from ? "" : Buffer.from(bytes.subarray(from, to + 1)));
    }
  },
  SETRANGE: {
    min: 3, max: 3, write: "key",
    handler: ({ engine, prefix }, _c, args) => {
      const offset = int(args[1]);
      const patch = toBytes(args[2]);
      if (offset < 0 || offset + patch.length > 16 * 1024 * 1024) throw new CommandError("offset is out of range");
      return engine.editCollection("s", prefix + key(args[0]), (current) => {
        const before = current === undefined ? Buffer.alloc(0) : toBytes(current);
        if (patch.length === 0) return { keep: true, result: integer(before.length) };
        const value = Buffer.alloc(Math.max(before.length, offset + patch.length));
        before.copy(value);
        patch.copy(value, offset);
        return { value: decodeArg(value), result: integer(value.length) };
      });
    }
  },
  INCRBYFLOAT: {
    min: 2, max: 2, write: "key",
    handler: ({ engine, prefix }, _c, args) => {
      const amount = number(args[1]);
      return engine.editCollection("s", prefix + key(args[0]), (current) => {
        const value = addFloat(current, amount);
        return { value, result: bulk(value) };
      });
    }
  },
  BITCOUNT: {
    min: 1, max: 4,
    handler: async ({ db }, _c, args) => {
      const unit = args.length === 4 ? upper(args[3]) : "BYTE";
      if (args.length === 2 || (unit !== "BYTE" && unit !== "BIT")) throw syntaxError();
      const value = await db.get(key(args[0]));
      const bytes = value === undefined ? Buffer.alloc(0) : toBytes(value);
      if (args.length === 1) return integer(bits([...bytes]));
      if (unit === "BYTE") return integer(bits(slice([...bytes], int(args[1]), int(args[2]))));
      const all = [...bytes].flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((shift) => (byte >> shift) & 1));
      return integer(bits(slice(all, int(args[1]), int(args[2]))));
    }
  },
  SETBIT: {
    min: 3, max: 3, write: "key",
    handler: async ({ db }, _c, args) => {
      if (args[2] !== "0" && args[2] !== "1") throw new CommandError("bit is not an integer or out of range");
      return integer(await db.setbit(key(args[0]), int(args[1]), args[2] === "1" ? 1 : 0));
    }
  },
  GETBIT: { min: 2, max: 2, handler: async ({ db }, _c, args) => integer(await db.getbit(key(args[0]), int(args[1]))) },
  BITOP: {
    min: 3, write: "all",
    handler: async ({ db }, _c, args) => {
      const operation = upper(args[0]);
      const sources = args.slice(2).map(key);
      if (!["AND", "OR", "XOR", "NOT"].includes(operation) || (operation === "NOT" && sources.length !== 1)) throw syntaxError();
      const inputs = (await db.mget(sources)).map((value) => value === undefined ? Buffer.alloc(0) : toBytes(value));
      const size = Math.max(...inputs.map((input) => input.length));
      const output = Buffer.alloc(size);
      for (let i = 0; i < size; i++) {
        const column = inputs.map((input) => input[i] ?? 0);
        output[i] = operation === "NOT" ? ~column[0] : column.reduce((a, b) => operation === "AND" ? a & b : operation === "OR" ? a | b : a ^ b);
      }
      if (size === 0) await db.del(key(args[1]));
      else await db.set(key(args[1]), output);
      return integer(size);
    }
  }
};

const bits = (bytes: number[]) => bytes.reduce((total, byte) => {
  for (let rest = byte; rest; rest &= rest - 1) total++;
  return total;
}, 0);

function addFloat(current: any, amount: number): string {
  const before = current === undefined ? 0 : Number(toBytes(current).toString());
  if (!Number.isFinite(before)) throw new CommandError("value is not a valid float");
  // Round away binary noise (0.1 + 0.2) as Redis does with its long doubles.
  const sum = Number((before + amount).toPrecision(15));
  if (!Number.isFinite(sum)) throw new CommandError("increment would produce NaN or Infinity");
  return String(sum);
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** EXPIRE and its variants, with the NX, XX, GT and LT conditions. */
function expiry(unit: "s" | "ms", absolute: boolean): Handler {
  return async ({ db }, _ctx, args) => {
    const name = key(args[0]);
    const amount = int(args[1]);
    const ms = unit === "s" ? amount * 1000 : amount;
    const at = absolute ? ms : Date.now() + ms;
    const flags = new Set(args.slice(2).map(upper));
    for (const flag of flags) if (!["NX", "XX", "GT", "LT"].includes(flag)) throw new CommandError(`Unsupported option ${flag}`);
    if (flags.size > 0) {
      if (flags.has("NX") && flags.size > 1) throw new CommandError("NX and XX, GT or LT options at the same time are not compatible");
      if (flags.has("GT") && flags.has("LT")) throw new CommandError("GT and LT options at the same time are not compatible");
      const remaining = await db.pttl(name);
      if (remaining === -2) return integer(0);
      const current = remaining === -1 ? Infinity : Date.now() + remaining;
      if ((flags.has("NX") && remaining !== -1) || (flags.has("XX") && remaining === -1) ||
        (flags.has("GT") && at <= current) || (flags.has("LT") && at >= current)) return integer(0);
    }
    return integer(await db.expireat(name, at) ? 1 : 0);
  };
}

function expiryTime(unit: "s" | "ms"): Handler {
  return async ({ db }, _c, args) => {
    const remaining = await db.pttl(key(args[0]));
    return integer(remaining < 0 ? remaining : unit === "s" ? Math.round((Date.now() + remaining) / 1000) : Date.now() + remaining);
  };
}

const keys: Record<string, CommandSpec> = {
  EXPIRE: { min: 2, max: 4, write: "key", handler: expiry("s", false) },
  PEXPIRE: { min: 2, max: 4, write: "key", handler: expiry("ms", false) },
  EXPIREAT: { min: 2, max: 4, write: "key", handler: expiry("s", true) },
  PEXPIREAT: { min: 2, max: 4, write: "key", handler: expiry("ms", true) },
  EXPIRETIME: { min: 1, max: 1, handler: expiryTime("s") },
  PEXPIRETIME: { min: 1, max: 1, handler: expiryTime("ms") },
  TOUCH: { min: 1, handler: async ({ db }, _c, args) => { let n = 0; for (const name of args) if (await db.exists(key(name))) n++; return integer(n); } },
  COPY: {
    min: 2, max: 5, write: "all",
    handler: async ({ db, engine, prefix }, _c, args) => {
      const [from, to] = [key(args[0]), key(args[1])];
      let replace = false;
      for (let i = 2; i < args.length; i++) {
        if (upper(args[i]) === "REPLACE") replace = true;
        else if (upper(args[i]) === "DB" && args[i + 1] === "0") i++;
        else throw syntaxError();
      }
      if (from === to) return error("source and destination objects are the same");
      if (!replace && await db.exists(to)) return integer(0);
      return integer(await engine.copyKey(prefix + from, prefix + to) ? 1 : 0);
    }
  }
};

// ---------------------------------------------------------------------------
// Hashes
// ---------------------------------------------------------------------------

/**
 * Writes fields, giving them the hash's own expiry: in Redis a TTL belongs to
 * the whole key, so a field added later must not outlive it.
 */
async function writeHash({ db, engine, prefix }: Env, name: string, values: Record<string, any>): Promise<void> {
  const expiresAt = await engine.sharedExpiry("h", prefix + name);
  await db.hmset(name, values, expiresAt === undefined ? undefined : { ttl: Math.max(1, expiresAt - Date.now()) });
}

function pairs(args: RespArg[], command: string): Record<string, RespArg> {
  if (args.length % 2 !== 0) throw new CommandError(`wrong number of arguments for '${command}' command`);
  // No prototype, so a field may be called __proto__.
  const values: Record<string, RespArg> = Object.create(null);
  for (let i = 0; i < args.length; i += 2) values[key(args[i])] = args[i + 1];
  return values;
}

const hashes: Record<string, CommandSpec> = {
  HSET: {
    min: 3, write: "key",
    handler: async (env, _c, args) => {
      const name = key(args[0]);
      const values = pairs(args.slice(1), "hset");
      const before = await env.db.hmget(name, Object.keys(values));
      await writeHash(env, name, values);
      return integer(before.filter((value) => value === undefined).length);
    }
  },
  HMSET: { min: 3, write: "key", handler: async (env, _c, args) => { await writeHash(env, key(args[0]), pairs(args.slice(1), "hmset")); return OK; } },
  HSETNX: {
    min: 3, max: 3, write: "key",
    handler: async (env, _c, args) => {
      const [name, field] = [key(args[0]), key(args[1])];
      if (await env.db.hexists(name, field)) return integer(0);
      await writeHash(env, name, pairs(args.slice(1), "hsetnx"));
      return integer(1);
    }
  },
  HINCRBY: {
    min: 3, max: 3, write: "key",
    handler: async (env, _c, args) => {
      const [name, field, amount] = [key(args[0]), key(args[1]), int(args[2])];
      const expiresAt = await env.db.hexists(name, field) ? undefined : await env.engine.sharedExpiry("h", env.prefix + name);
      const value = await env.db.hincrby(name, field, amount);
      if (expiresAt !== undefined) await env.db.hset(name, field, value, { ttl: Math.max(1, expiresAt - Date.now()) });
      return integer(value);
    }
  },
  HINCRBYFLOAT: {
    min: 3, max: 3, write: "key",
    handler: async (env, _c, args) => {
      const [name, field] = [key(args[0]), key(args[1])];
      const value = addFloat(await env.db.hget(name, field), number(args[2]));
      const values = Object.create(null);
      values[field] = value;
      await writeHash(env, name, values);
      return bulk(value);
    }
  },
  HSTRLEN: { min: 2, max: 2, handler: async ({ db }, _c, args) => { const value = await db.hget(key(args[0]), key(args[1])); return integer(value === undefined ? 0 : toBytes(value).length); } },
  HRANDFIELD: {
    min: 1, max: 3,
    handler: async ({ db }, ctx, args) => {
      const entries = Object.entries(await db.hgetall(key(args[0])));
      if (args.length === 1) return bulk(pick(entries, 1)[0]?.[0]);
      const withValues = args.length === 3;
      if (withValues && upper(args[2]) !== "WITHVALUES") throw syntaxError();
      const picked = pick(entries, int(args[1]));
      if (!withValues) return array(picked.map(([field]) => field));
      return ctx.protocol === 3 ? list(picked.map(array)) : array(picked.flat());
    }
  }
};

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

type Side = "LEFT" | "RIGHT";

const popFrom = ({ engine, prefix }: Env, name: string, side: Side, amount: number): Promise<any[] | undefined> =>
  engine.editCollection("l", prefix + name, (current: any[] | undefined) => {
    if (!current?.length) return { keep: true, result: undefined };
    const taken = side === "LEFT" ? current.slice(0, amount) : current.slice(Math.max(0, current.length - amount)).reverse();
    return { value: side === "LEFT" ? current.slice(amount) : current.slice(0, Math.max(0, current.length - amount)), result: taken };
  });

function pop(side: Side): Handler {
  return async (env, _c, args) => {
    if (args.length === 1) return bulk((await popFrom(env, key(args[0]), side, 1))?.[0]);
    const items = await popFrom(env, key(args[0]), side, count(args[1]));
    return items ? array(items) : nullArray;
  };
}

function blockingPop(side: Side): Handler {
  return (env, ctx, args) => {
    const names = args.slice(0, -1).map(key);
    return blocking(env, ctx, "l", names, timeout(args[args.length - 1]), async () => {
      for (const name of names) {
        const take = () => popFrom(env, name, side, 1);
        const items = await (ctx.executing ? take() : env.locks.shared(take));
        if (items) return array([name, items[0]]);
      }
      return undefined;
    });
  };
}

const side = (arg: RespArg): Side => {
  const word = upper(arg);
  if (word !== "LEFT" && word !== "RIGHT") throw syntaxError();
  return word;
};

async function move(env: Env, from: string, to: string, take: Side, put: Side): Promise<any> {
  const items = await popFrom(env, from, take, 1);
  if (!items) return undefined;
  await (put === "LEFT" ? env.db.lpush(to, items) : env.db.rpush(to, items));
  return items[0];
}

function blockingMove(env: Env, ctx: ConnectionContext, from: string, to: string, take: Side, put: Side, wait: RespArg): Promise<Reply> {
  return blocking(env, ctx, "l", [from], timeout(wait), () => exclusively(env, ctx, async () => {
    const item = await move(env, from, to, take, put);
    return item === undefined ? undefined : bulk(item);
  }));
}

const editList = ({ engine, prefix }: Env, name: RespArg, edit: (items: any[]) => { value?: any[]; keep?: boolean; result: Reply }) =>
  engine.editCollection<Reply>("l", prefix + key(name), (current) => edit(current ?? []));

const lists: Record<string, CommandSpec> = {
  LPOP: { min: 1, max: 2, write: "key", handler: pop("LEFT") },
  RPOP: { min: 1, max: 2, write: "key", handler: pop("RIGHT") },
  BLPOP: { min: 2, write: "self", handler: blockingPop("LEFT") },
  BRPOP: { min: 2, write: "self", handler: blockingPop("RIGHT") },
  LPUSHX: { min: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.llen(key(args[0])) ? await db.lpush(key(args[0]), args.slice(1)) : 0) },
  RPUSHX: { min: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.llen(key(args[0])) ? await db.rpush(key(args[0]), args.slice(1)) : 0) },
  LMOVE: { min: 4, max: 4, write: "all", handler: async (env, _c, args) => bulk(await move(env, key(args[0]), key(args[1]), side(args[2]), side(args[3]))) },
  RPOPLPUSH: { min: 2, max: 2, write: "all", handler: async (env, _c, args) => bulk(await move(env, key(args[0]), key(args[1]), "RIGHT", "LEFT")) },
  BLMOVE: { min: 5, max: 5, write: "self", handler: (env, ctx, args) => blockingMove(env, ctx, key(args[0]), key(args[1]), side(args[2]), side(args[3]), args[4]) },
  BRPOPLPUSH: { min: 3, max: 3, write: "self", handler: (env, ctx, args) => blockingMove(env, ctx, key(args[0]), key(args[1]), "RIGHT", "LEFT", args[2]) },
  LSET: {
    min: 3, max: 3, write: "key",
    handler: (env, _c, args) => {
      const index = int(args[1]);
      return editList(env, args[0], (items) => {
        const at = index < 0 ? items.length + index : index;
        if (items.length === 0) throw new CommandError("no such key");
        if (at < 0 || at >= items.length) throw new CommandError("index out of range");
        items[at] = args[2];
        return { value: items, result: OK };
      });
    }
  },
  LTRIM: { min: 3, max: 3, write: "key", handler: (env, _c, args) => editList(env, args[0], (items) => ({ value: slice(items, int(args[1]), int(args[2])), result: OK })) },
  LREM: {
    min: 3, max: 3, write: "key",
    handler: (env, _c, args) => {
      const wanted = int(args[1]);
      return editList(env, args[0], (items) => {
        let left = wanted === 0 ? Infinity : Math.abs(wanted);
        const keepItem = (item: any) => !(left > 0 && same(item, args[2]) && left--);
        const value = wanted < 0 ? [...items].reverse().filter(keepItem).reverse() : items.filter(keepItem);
        return { value, keep: value.length === items.length, result: integer(items.length - value.length) };
      });
    }
  },
  LINSERT: {
    min: 4, max: 4, write: "key",
    handler: (env, _c, args) => {
      const where = upper(args[1]);
      if (where !== "BEFORE" && where !== "AFTER") throw syntaxError();
      return editList(env, args[0], (items) => {
        const at = items.findIndex((item) => same(item, args[2]));
        if (at < 0) return { keep: true, result: integer(items.length === 0 ? 0 : -1) };
        items.splice(where === "BEFORE" ? at : at + 1, 0, args[3]);
        return { value: items, result: integer(items.length) };
      });
    }
  },
  LPOS: {
    min: 2, max: 8,
    handler: async ({ engine, prefix }, _c, args) => {
      let rank = 1;
      let amount: number | undefined;
      for (let i = 2; i < args.length; i += 2) {
        const word = upper(args[i]);
        if (word === "RANK") rank = int(args[i + 1]);
        else if (word === "COUNT") amount = count(args[i + 1]);
        else if (word === "MAXLEN") count(args[i + 1]);
        else throw syntaxError();
      }
      if (rank === 0) throw new CommandError("RANK can't be zero");
      const items = await engine.readCollection("l", prefix + key(args[0]));
      let found = items.flatMap((item, index) => same(item, args[1]) ? [index] : []);
      if (rank < 0) found.reverse();
      found = found.slice(Math.abs(rank) - 1);
      if (amount === undefined) return found.length ? integer(found[0]) : bulk(null);
      return list((amount === 0 ? found : found.slice(0, amount)).map(integer));
    }
  }
};

// ---------------------------------------------------------------------------
// Sets
// ---------------------------------------------------------------------------

type SetOperation = "inter" | "union" | "diff";

async function combine({ db }: Env, names: string[], operation: SetOperation): Promise<any[]> {
  const [first, ...rest] = await Promise.all(names.map((name) => db.smembers(name)));
  if (operation === "union") return [...new Map([first, ...rest].flat().map((member) => [memberId(member), member])).values()];
  const others = rest.map((members) => new Set(members.map(memberId)));
  return first.filter((member: any) => operation === "inter"
    ? others.every((other) => other.has(memberId(member)))
    : !others.some((other) => other.has(memberId(member))));
}

const combination = (operation: SetOperation): CommandSpec => ({ min: 1, handler: async (env, _c, args) => set(await combine(env, args.map(key), operation)) });
const storedCombination = (operation: SetOperation): CommandSpec => ({
  min: 2, write: "all",
  handler: async (env, _c, args) => {
    const members = await combine(env, args.slice(1).map(key), operation);
    const target = key(args[0]);
    await env.db.del(target);
    if (members.length > 0) await env.db.sadd(target, members);
    return integer(members.length);
  }
});

const sets: Record<string, CommandSpec> = {
  SINTER: combination("inter"),
  SUNION: combination("union"),
  SDIFF: combination("diff"),
  SINTERSTORE: storedCombination("inter"),
  SUNIONSTORE: storedCombination("union"),
  SDIFFSTORE: storedCombination("diff"),
  SINTERCARD: {
    min: 2,
    handler: async (env, _c, args) => {
      const { keys: names, next } = keyList([...args, ""], 0);
      let limit = 0;
      if (next < args.length) {
        if (upper(args[next]) !== "LIMIT" || next + 2 !== args.length) throw syntaxError();
        limit = count(args[next + 1]);
      }
      const size = (await combine(env, names, "inter")).length;
      return integer(limit ? Math.min(limit, size) : size);
    }
  },
  SPOP: {
    min: 1, max: 2, write: "key",
    handler: ({ engine, prefix }, _c, args) => {
      const amount = args.length === 2 ? count(args[1]) : 1;
      return engine.editCollection<Reply>("st", prefix + key(args[0]), (current: any[] = []) => {
        const taken = pick(current, amount);
        const gone = new Set(taken.map(memberId));
        return {
          keep: taken.length === 0,
          value: current.filter((member) => !gone.has(memberId(member))),
          result: args.length === 2 ? set(taken) : bulk(taken[0])
        };
      });
    }
  },
  SRANDMEMBER: {
    min: 1, max: 2,
    handler: async ({ db }, _c, args) => {
      const picked = pick(await db.smembers(key(args[0])), args.length === 2 ? int(args[1]) : 1);
      return args.length === 2 ? array(picked) : bulk(picked[0]);
    }
  },
  SMISMEMBER: {
    min: 2,
    handler: async ({ db }, _c, args) => {
      const members = new Set((await db.smembers(key(args[0]))).map(memberId));
      return list(args.slice(1).map((member) => integer(members.has(memberId(member)) ? 1 : 0)));
    }
  },
  SMOVE: {
    min: 3, max: 3, write: "all",
    handler: async ({ db }, _c, args) => {
      if (!(await db.srem(key(args[0]), [args[2]]))) return integer(0);
      await db.sadd(key(args[1]), [args[2]]);
      return integer(1);
    }
  }
};

// ---------------------------------------------------------------------------
// Sorted sets
// ---------------------------------------------------------------------------

async function writeScores({ db, engine, prefix }: Env, name: string, entries: Scored[]): Promise<void> {
  const expiresAt = await engine.sharedExpiry("z", prefix + name);
  for (const { member, score } of entries) {
    await db.zset(name, member, score, expiresAt === undefined ? undefined : { ttl: Math.max(1, expiresAt - Date.now()) });
  }
}

const allScores = (db: Env["db"], name: string) => db.zrange(name, 0, -1, { withScores: true }) as Promise<Scored[]>;

async function zpop({ db }: Env, name: string, from: "MIN" | "MAX", amount: number): Promise<Scored[]> {
  if (amount === 0) return [];
  const taken = await (from === "MIN" ? db.zrange(name, 0, amount - 1, { withScores: true }) : db.zrevrange(name, 0, amount - 1, { withScores: true })) as Scored[];
  for (const { member } of taken) await db.zrem(name, member);
  return taken;
}

const zpopCommand = (from: "MIN" | "MAX"): CommandSpec => ({
  min: 1, max: 2, write: "key",
  handler: async (env, ctx, args) => {
    const taken = await zpop(env, key(args[0]), from, args.length === 2 ? count(args[1]) : 1);
    return args.length === 2 ? scored(taken, true, ctx.protocol) : list(taken.flatMap((entry) => [bulk(entry.member), double(entry.score)]));
  }
});

const blockingZpop = (from: "MIN" | "MAX"): CommandSpec => ({
  min: 2, write: "self",
  handler: (env, ctx, args) => {
    const names = args.slice(0, -1).map(key);
    return blocking(env, ctx, "z", names, timeout(args[args.length - 1]), () => exclusively(env, ctx, async () => {
      for (const name of names) {
        const [entry] = await zpop(env, name, from, 1);
        if (entry) return list([bulk(name), bulk(entry.member), double(entry.score)]);
      }
      return undefined;
    }));
  }
});

/** ZUNION, ZINTER, ZDIFF and their STORE forms; plain sets count as score 1. */
function zcombine(operation: SetOperation, store: boolean): CommandSpec {
  return {
    min: store ? 3 : 2,
    write: store ? "all" : undefined,
    handler: async ({ db }, ctx, args) => {
      const start = store ? 1 : 0;
      const { keys: names, next } = keyList([...args, ""], start);
      let weights = names.map(() => 1);
      let aggregate = "SUM";
      let withScores = false;
      for (let i = next; i < args.length; i++) {
        const word = upper(args[i]);
        if (word === "WITHSCORES" && !store) withScores = true;
        else if (word === "AGGREGATE" && operation !== "diff" && ["SUM", "MIN", "MAX"].includes(upper(args[i + 1]))) aggregate = upper(args[++i]);
        else if (word === "WEIGHTS" && operation !== "diff" && i + names.length < args.length) {
          weights = args.slice(i + 1, i + 1 + names.length).map(number);
          i += names.length;
        } else throw syntaxError();
      }
      const inputs = await Promise.all(names.map(async (name, index) => {
        const entries = await allScores(db, name);
        const members = entries.length > 0 ? entries : (await db.smembers(name)).map((member) => ({ member: toBytes(member).toString(), score: 1 }));
        return new Map(members.map((entry) => [entry.member, entry.score * weights[index]]));
      }));
      const result = new Map<string, number>();
      for (const member of operation === "union" ? new Set(inputs.flatMap((input) => [...input.keys()])) : inputs[0].keys()) {
        const present = inputs.filter((input) => input.has(member)).map((input) => input.get(member)!);
        if (operation === "inter" && present.length < inputs.length) continue;
        if (operation === "diff" && present.length > 1) continue;
        result.set(member, aggregate === "MIN" ? Math.min(...present) : aggregate === "MAX" ? Math.max(...present) : present.reduce((a, b) => a + b));
      }
      const entries = [...result].map(([member, score]) => ({ member, score }))
        .sort((a, b) => a.score - b.score || Buffer.compare(Buffer.from(a.member), Buffer.from(b.member)));
      if (!store) return scored(entries, withScores, ctx.protocol);
      const target = key(args[0]);
      await db.del(target);
      for (const { member, score } of entries) await db.zset(target, member, score);
      return integer(entries.length);
    }
  };
}

/** A BYLEX bound: "-", "+", "[member" or "(member". */
function lexBound(arg: RespArg): (member: string) => number {
  const value = text(arg);
  if (value === "-") return () => 1;
  if (value === "+") return () => -1;
  if (value[0] !== "[" && value[0] !== "(") throw new CommandError("min or max not valid string range item");
  const edge = Buffer.from(value.slice(1));
  return (member) => Buffer.compare(Buffer.from(member), edge) || (value[0] === "[" ? 0 : Number.NaN);
}

export async function lexRange(db: Env["db"], name: string, min: RespArg, max: RespArg): Promise<string[]> {
  const [low, high] = [lexBound(min), lexBound(max)];
  return (await allScores(db, name)).map((entry) => entry.member).filter((member) => low(member) >= 0 && high(member) <= 0);
}

const sortedSets: Record<string, CommandSpec> = {
  ZADD: {
    min: 3, write: "key",
    handler: async (env, _c, args) => {
      const flags = new Set<string>();
      let at = 1;
      while (["NX", "XX", "GT", "LT", "CH", "INCR"].includes(upper(args[at]))) flags.add(upper(args[at++]));
      const rest = args.slice(at);
      if (rest.length === 0 || rest.length % 2 !== 0) throw syntaxError();
      if (flags.has("NX") && flags.has("XX")) throw new CommandError("XX and NX options at the same time are not compatible");
      if ([flags.has("NX"), flags.has("GT"), flags.has("LT")].filter(Boolean).length > 1) throw new CommandError("GT, LT, and/or NX options at the same time are not compatible");
      if (flags.has("INCR") && rest.length !== 2) throw new CommandError("INCR option supports a single increment-element pair");
      const name = key(args[0]);
      const entries: Scored[] = [];
      for (let i = 0; i < rest.length; i += 2) entries.push({ score: score(rest[i]), member: key(rest[i + 1]) });
      const current = new Map<string, number>();
      let added = 0;
      let changed = 0;
      let last: number | undefined;
      const writes = new Map<string, number>();
      for (const entry of entries) {
        if (!current.has(entry.member)) {
          const stored = await env.db.zscore(name, entry.member);
          if (stored !== undefined) current.set(entry.member, stored);
        }
        const before = current.get(entry.member);
        const next = flags.has("INCR") ? (before ?? 0) + entry.score : entry.score;
        if ((flags.has("NX") && before !== undefined) || (flags.has("XX") && before === undefined) ||
          (before !== undefined && ((flags.has("GT") && next <= before) || (flags.has("LT") && next >= before)))) continue;
        if (before === undefined) added++;
        else if (next !== before) changed++;
        current.set(entry.member, next);
        writes.set(entry.member, next);
        last = next;
      }
      await writeScores(env, name, [...writes].map(([member, value]) => ({ member, score: value })));
      if (flags.has("INCR")) return last === undefined ? bulk(null) : double(last);
      return integer(flags.has("CH") ? added + changed : added);
    }
  },
  ZINCRBY: {
    min: 3, max: 3, write: "key",
    handler: async (env, _c, args) => {
      const [name, member] = [key(args[0]), key(args[2])];
      const next = (await env.db.zscore(name, member) ?? 0) + number(args[1]);
      await writeScores(env, name, [{ member, score: next }]);
      return double(next);
    }
  },
  ZMSCORE: {
    min: 2,
    handler: async ({ db }, _c, args) => {
      const replies: Reply[] = [];
      for (const member of args.slice(1)) {
        const value = await db.zscore(key(args[0]), key(member));
        replies.push(value === undefined ? bulk(null) : double(value));
      }
      return list(replies);
    }
  },
  ZPOPMIN: zpopCommand("MIN"),
  ZPOPMAX: zpopCommand("MAX"),
  BZPOPMIN: blockingZpop("MIN"),
  BZPOPMAX: blockingZpop("MAX"),
  ZREMRANGEBYRANK: {
    min: 3, max: 3, write: "key",
    handler: async ({ db }, _c, args) => {
      const members = await db.zrange(key(args[0]), int(args[1]), int(args[2]));
      for (const member of members) await db.zrem(key(args[0]), member);
      return integer(members.length);
    }
  },
  ZRANGEBYLEX: {
    min: 3, max: 6,
    handler: async ({ db }, _c, args) => {
      const members = await lexRange(db, key(args[0]), args[1], args[2]);
      if (args.length === 3) return array(members);
      if (args.length !== 6 || upper(args[3]) !== "LIMIT") throw syntaxError();
      const [offset, size] = [int(args[4]), int(args[5])];
      return array(members.slice(offset, size < 0 ? undefined : offset + size));
    }
  },
  ZLEXCOUNT: { min: 3, max: 3, handler: async ({ db }, _c, args) => integer((await lexRange(db, key(args[0]), args[1], args[2])).length) },
  ZREMRANGEBYLEX: {
    min: 3, max: 3, write: "key",
    handler: async ({ db }, _c, args) => {
      const members = await lexRange(db, key(args[0]), args[1], args[2]);
      for (const member of members) await db.zrem(key(args[0]), member);
      return integer(members.length);
    }
  },
  ZRANDMEMBER: {
    min: 1, max: 3,
    handler: async ({ db }, ctx, args) => {
      const entries = await allScores(db, key(args[0]));
      if (args.length === 1) return bulk(pick(entries, 1)[0]?.member);
      if (args.length === 3 && upper(args[2]) !== "WITHSCORES") throw syntaxError();
      return scored(pick(entries, int(args[1])), args.length === 3, ctx.protocol);
    }
  },
  ZUNION: zcombine("union", false),
  ZINTER: zcombine("inter", false),
  ZDIFF: zcombine("diff", false),
  ZUNIONSTORE: zcombine("union", true),
  ZINTERSTORE: zcombine("inter", true),
  ZDIFFSTORE: zcombine("diff", true)
};

function score(arg: RespArg): number {
  if (typeof arg === "string" && /^[+-]?inf(inity)?$/i.test(arg)) throw new CommandError("infinite scores are not supported");
  return number(arg);
}

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

interface StreamEntry { id: string; fields: Record<string, any> }

const streamEntry = (entry: StreamEntry): Reply => list([bulk(entry.id), array(Object.entries(entry.fields).flat())]);

function compareIds(a: string, b: string): number {
  const [[aMs, aSeq = 0], [bMs, bSeq = 0]] = [a.split("-").map(Number), b.split("-").map(Number)];
  return aMs - bMs || aSeq - bSeq;
}

/** [MAXLEN|MINID [=|~] threshold [LIMIT n]] at `at`. "~" trims exactly, which Redis allows. */
function trimOption(args: RespArg[], at: number): { trim: (entries: StreamEntry[]) => StreamEntry[]; next: number } | undefined {
  const word = upper(args[at]);
  if (word !== "MAXLEN" && word !== "MINID") return undefined;
  let next = at + 1;
  if (args[next] === "~" || args[next] === "=") next++;
  const threshold = text(args[next++]);
  if (upper(args[next]) === "LIMIT") next += 2;
  if (word === "MINID") {
    if (!/^\d+(-\d+)?$/.test(threshold)) throw new CommandError("Invalid stream ID specified as stream command argument");
    return { next, trim: (entries) => entries.filter((entry) => compareIds(entry.id, threshold) >= 0) };
  }
  const size = count(threshold);
  return { next, trim: (entries) => entries.slice(Math.max(0, entries.length - size)) };
}

const editStream = ({ engine, prefix }: Env, name: string, edit: (entries: StreamEntry[]) => StreamEntry[]): Promise<number> =>
  engine.editCollection("x", prefix + name, (current: StreamEntry[] = []) => {
    const value = edit(current);
    return { value, keep: value.length === current.length, result: current.length - value.length };
  });

function xrange(reverse: boolean): CommandSpec {
  return {
    min: 3, max: 5,
    handler: async ({ db }, _c, args) => {
      let limit: number | undefined;
      if (args.length > 3) {
        if (args.length !== 5 || upper(args[3]) !== "COUNT") throw syntaxError();
        limit = count(args[4]);
        if (limit === 0) return list([]);
      }
      const [start, end] = reverse ? [args[2], args[1]] : [args[1], args[2]];
      const entries = await db.xrange(key(args[0]), text(start), text(end), reverse ? undefined : limit);
      return list((reverse ? entries.reverse().slice(0, limit) : entries).map(streamEntry));
    }
  };
}

const streams: Record<string, CommandSpec> = {
  XADD: {
    min: 4, write: "key",
    handler: async (env, _c, args) => {
      const name = key(args[0]);
      let at = 1;
      if (upper(args[at]) === "NOMKSTREAM") {
        at++;
        if ((await env.engine.readCollection("x", env.prefix + name)).length === 0) return bulk(null);
      }
      const option = trimOption(args, at);
      if (option) at = option.next;
      const id = text(args[at++]);
      if (at >= args.length) throw new CommandError("wrong number of arguments for 'xadd' command");
      const added = await env.db.xadd(name, pairs(args.slice(at), "xadd"), id);
      if (option) await editStream(env, name, option.trim);
      return bulk(added);
    }
  },
  XLEN: { min: 1, max: 1, handler: async ({ engine, prefix }, _c, args) => integer((await engine.readCollection("x", prefix + key(args[0]))).length) },
  XRANGE: xrange(false),
  XREVRANGE: xrange(true),
  XDEL: {
    min: 2, write: "key",
    handler: async (env, _c, args) => {
      const ids = new Set(args.slice(1).map((id) => text(id).includes("-") ? text(id) : `${text(id)}-0`));
      return integer(await editStream(env, key(args[0]), (entries) => entries.filter((entry) => !ids.has(entry.id))));
    }
  },
  XTRIM: {
    min: 3, write: "key",
    handler: async (env, _c, args) => {
      const option = trimOption(args, 1);
      if (!option || option.next !== args.length) throw syntaxError();
      return integer(await editStream(env, key(args[0]), option.trim));
    }
  },
  XREAD: {
    min: 3, write: "self",
    handler: async (env, ctx, args) => {
      let limit: number | undefined;
      let wait: number | undefined;
      let at = 0;
      for (; at < args.length && upper(args[at]) !== "STREAMS"; at += 2) {
        if (upper(args[at]) === "COUNT") limit = count(args[at + 1]);
        else if (upper(args[at]) === "BLOCK") wait = count(args[at + 1]);
        else throw syntaxError();
      }
      const rest = args.slice(at + 1);
      if (rest.length === 0 || rest.length % 2 !== 0) throw new CommandError("Unbalanced 'xread' list of streams: for each stream key an ID or '$' must be specified.");
      const names = rest.slice(0, rest.length / 2).map(key);
      const from: Record<string, string> = Object.create(null);
      for (let i = 0; i < names.length; i++) {
        const id = text(rest[names.length + i]);
        const entries = id === "$" ? await env.engine.readCollection("x", env.prefix + names[i]) : [];
        from[names[i]] = id === "$" ? entries[entries.length - 1]?.id ?? "0-0" : id;
      }
      const read = async (): Promise<Reply | undefined> => {
        const found = await env.db.xread(from, limit);
        if (found.length === 0) return undefined;
        const items = found.map((stream): [Reply, Reply] => [bulk(stream.key), list(stream.entries.map(streamEntry))]);
        return ctx.protocol === 3 ? map(items) : list(items.map((item) => list(item)));
      };
      return wait === undefined ? await read() ?? nullArray : blocking(env, ctx, "x", names, wait, read);
    }
  }
};

// ---------------------------------------------------------------------------
// HyperLogLog, geo, JSON
// ---------------------------------------------------------------------------

interface GeoEntry { longitude: number; latitude: number; member: string }

const METERS: Record<string, number> = { M: 1, KM: 1000, MI: 1609.34, FT: 0.3048 };

function unit(arg: RespArg | undefined): number {
  const meters = METERS[upper(arg)];
  if (!meters) throw new CommandError("unsupported unit provided. please use M, KM, FT, MI");
  return meters;
}

function distance(a: GeoEntry, b: GeoEntry): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const u = Math.sin(radians(b.latitude - a.latitude) / 2);
  const v = Math.sin(radians(b.longitude - a.longitude) / 2);
  return 2 * 6372797.560856 * Math.asin(Math.sqrt(u * u + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * v * v));
}

const others: Record<string, CommandSpec> = {
  PFADD: { min: 1, write: "key", handler: async ({ db }, _c, args) => integer(await db.pfadd(key(args[0]), args.slice(1).map((value) => toBytes(value).toString("latin1")))) },
  PFCOUNT: { min: 1, handler: async ({ db }, _c, args) => integer(await db.pfcount(args.map(key))) },
  PFMERGE: { min: 1, write: "all", handler: async ({ db }, _c, args) => { await db.pfmerge(key(args[0]), args.slice(1).map(key)); return OK; } },

  GEOADD: {
    min: 4, write: "key",
    handler: async ({ db }, _c, args) => {
      const rest = args.slice(1);
      if (rest.length % 3 !== 0) throw syntaxError();
      const entries: GeoEntry[] = [];
      for (let i = 0; i < rest.length; i += 3) entries.push({ longitude: number(rest[i]), latitude: number(rest[i + 1]), member: key(rest[i + 2]) });
      return integer(await db.geoadd(key(args[0]), entries));
    }
  },
  GEOPOS: {
    min: 1,
    handler: async ({ engine, prefix }, _c, args) => {
      const entries = new Map((await engine.readCollection("geo", prefix + key(args[0]))).map((entry: GeoEntry) => [entry.member, entry]));
      return list(args.slice(1).map((member) => {
        const entry = entries.get(key(member));
        return entry ? list([double(entry.longitude), double(entry.latitude)]) : nullArray;
      }));
    }
  },
  GEODIST: {
    min: 3, max: 4,
    handler: async ({ engine, prefix }, _c, args) => {
      const entries: GeoEntry[] = await engine.readCollection("geo", prefix + key(args[0]));
      const [from, to] = [args[1], args[2]].map((member) => entries.find((entry) => entry.member === key(member)));
      const meters = args.length === 4 ? unit(args[3]) : 1;
      return from && to ? bulk((distance(from, to) / meters).toFixed(4)) : bulk(null);
    }
  },
  GEOSEARCH: {
    min: 6,
    handler: async ({ engine, prefix }, _c, args) => {
      const entries: GeoEntry[] = await engine.readCollection("geo", prefix + key(args[0]));
      let center: GeoEntry | undefined;
      let inside: ((entry: GeoEntry) => boolean) | undefined;
      let meters = 1;
      let order = "";
      let limit: number | undefined;
      const shown = new Set<string>();
      for (let i = 1; i < args.length; i++) {
        const word = upper(args[i]);
        if (word === "FROMMEMBER") {
          const member = key(args[++i]);
          center = entries.find((entry) => entry.member === member);
          if (!center) throw new CommandError("could not decode requested zset member");
        } else if (word === "FROMLONLAT") center = { longitude: number(args[++i]), latitude: number(args[++i]), member: "" };
        else if (word === "BYRADIUS") {
          const radius = number(args[++i]);
          meters = unit(args[++i]);
          inside = (entry) => distance(center!, entry) <= radius * meters;
        } else if (word === "BYBOX") {
          const [width, height] = [number(args[++i]), number(args[++i])];
          meters = unit(args[++i]);
          inside = (entry) => distance(center!, { ...entry, longitude: center!.longitude }) <= height * meters / 2 &&
            distance({ ...center!, latitude: entry.latitude }, entry) <= width * meters / 2;
        } else if (word === "ASC" || word === "DESC") order = word;
        else if (word === "COUNT") {
          limit = count(args[++i]);
          if (upper(args[i + 1]) === "ANY") i++;
        } else if (word === "WITHCOORD" || word === "WITHDIST") shown.add(word);
        else throw syntaxError();
      }
      if (!center || !inside) throw syntaxError();
      let found = entries.filter(inside).map((entry) => ({ entry, away: distance(center!, entry) }));
      if (order || limit !== undefined) found.sort((a, b) => order === "DESC" ? b.away - a.away : a.away - b.away);
      if (limit !== undefined) found = found.slice(0, limit);
      if (shown.size === 0) return array(found.map(({ entry }) => entry.member));
      return list(found.map(({ entry, away }) => list([
        bulk(entry.member),
        ...(shown.has("WITHDIST") ? [bulk((away / meters).toFixed(4))] : []),
        ...(shown.has("WITHCOORD") ? [list([double(entry.longitude), double(entry.latitude)])] : [])
      ])));
    }
  },

  "JSON.SET": {
    min: 3, max: 4, write: "key",
    handler: async ({ db }, _c, args) => {
      const [name, path, flag] = [key(args[0]), jsonPath(args[1]), upper(args[3])];
      if (args.length === 4) {
        if (flag !== "NX" && flag !== "XX") throw syntaxError();
        if ((await db.jsonget(name, path) !== undefined) !== (flag === "XX")) return bulk(null);
      }
      let value: unknown;
      try { value = JSON.parse(text(args[2])); } catch { throw new CommandError("the value is not valid JSON"); }
      await db.jsonset(name, value, path);
      return OK;
    }
  },
  "JSON.GET": {
    min: 1,
    handler: async ({ db }, _c, args) => {
      const name = key(args[0]);
      if (await db.jsonget(name) === undefined) return bulk(null);
      const read = async (arg: RespArg) => {
        const value = await db.jsonget(name, jsonPath(arg));
        // A "$" path answers a list of matches, an old-style path the value itself.
        if (text(arg).startsWith("$")) return value === undefined ? [] : [value];
        if (value === undefined) throw new CommandError(`Path '${text(arg)}' does not exist`);
        return value;
      };
      const paths = args.slice(1);
      if (paths.length === 0) return bulk(JSON.stringify(await db.jsonget(name)));
      if (paths.length === 1) return bulk(JSON.stringify(await read(paths[0])));
      const result: Array<[string, unknown]> = [];
      for (const path of paths) result.push([text(path), await read(path)]);
      return bulk(JSON.stringify(Object.fromEntries(result)));
    }
  },
  "JSON.DEL": { min: 1, max: 2, write: "key", handler: async ({ db }, _c, args) => integer(await db.jsondel(key(args[0]), args.length === 2 ? jsonPath(args[1]) : "$")) }
};

/** "." and ".a.b", the pre-JSONPath spelling, mean "$" and "$.a.b". */
function jsonPath(arg: RespArg): string {
  const path = text(arg);
  if (path.startsWith("$")) return path;
  return path === "." ? "$" : `$${path.startsWith(".") || path.startsWith("[") ? "" : "."}${path}`;
}

export const COLLECTION_COMMANDS: Record<string, CommandSpec> = {
  ...strings, ...keys, ...hashes, ...lists, ...sets, ...sortedSets, ...streams, ...others
};
