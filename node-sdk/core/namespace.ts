import type {
  AtomicRequest,
  BatchOperation,
  MSetEntry,
  KeyPageOptions,
  ScanOptions,
  SSDiskDBClient
} from "./index.ts";
import { getDataOperation } from "./operation-catalog.ts";
import { DATA_PREFIXES, parseStorageKey, serverNamespacePrefix, storageKey, storagePrefix } from "./keys.ts";

export { serverNamespacePrefix };

/**
 * The storage key `rawKey` as the namespace `prefix` sees it (the prefix
 * removed from its name), or undefined if it belongs to another namespace.
 */
function unscopeStorageKey(rawKey: string, prefix: string): string | undefined {
  const parsed = parseStorageKey(rawKey);
  if (!parsed || !parsed.name.startsWith(prefix)) return undefined;
  return storageKey(parsed.kind, parsed.name.slice(prefix.length), parsed.field);
}

export function scopedClient(client: SSDiskDBClient, serverId: string): SSDiskDBClient {
  const prefix = serverNamespacePrefix(serverId);
  const core = client as SSDiskDBClient & { keysUnder?: (namePrefix: string, pattern?: string) => Promise<string[]> };
  const namespaceKeys = async (pattern = "*"): Promise<string[]> => {
    if (core.keysUnder) return core.keysUnder(prefix, pattern);
    const keys = await client.keys(`${prefix}${pattern}`);
    return keys.map((key) => key.startsWith(prefix) ? key.substring(prefix.length) : key);
  };
  const scopeKey = (key: string) => `${prefix}${key}`;
  const scoped: Partial<SSDiskDBClient> = {
    set: (key, value, options) => client.set(scopeKey(key), value, options),
    get: (key) => client.get(scopeKey(key)),
    setnx: (key, value, options) => client.setnx(scopeKey(key), value, options),
    getset: (key, value, options) => client.getset(scopeKey(key), value, options),
    append: (key, value) => client.append(scopeKey(key), value),
    strlen: (key) => client.strlen(scopeKey(key)),
    del: (key, options) => client.del(scopeKey(key), options),
    unlink: (key, options) => client.unlink(scopeKey(key), options),
    exists: (key) => client.exists(scopeKey(key)),
    expire: (key, ttl) => client.expire(scopeKey(key), ttl),
    expireat: (key, timestampMs) => client.expireat(scopeKey(key), timestampMs),
    pexpire: (key, ttl) => client.pexpire(scopeKey(key), ttl),
    ttl: (key) => client.ttl(scopeKey(key)),
    pttl: (key) => client.pttl(scopeKey(key)),
    persist: (key) => client.persist(scopeKey(key)),
    type: (key) => client.type(scopeKey(key)),
    rename: (key, newKey) => client.rename(scopeKey(key), scopeKey(newKey)),
    renamenx: (key, newKey) => client.renamenx(scopeKey(key), scopeKey(newKey)),
    incr: (key, num) => client.incr(scopeKey(key), num),
    decr: (key, num) => client.decr(scopeKey(key), num),
    incrby: (key, num) => client.incrby(scopeKey(key), num),
    decrby: (key, num) => client.decrby(scopeKey(key), num),
    mget: (keys) => client.mget(keys.map(scopeKey)),
    mset: (entries: MSetEntry[]) => client.mset(entries.map((entry) => Array.isArray(entry)
      ? [scopeKey(entry[0]), entry[1]]
      : { ...entry, key: scopeKey(entry.key) })),
    msetnx: (entries: MSetEntry[]) => client.msetnx(entries.map((entry) => Array.isArray(entry)
      ? [scopeKey(entry[0]), entry[1]]
      : { ...entry, key: scopeKey(entry.key) })),
    mdelete: (keys) => client.mdelete(keys.map(scopeKey)),
    batch: (operations: BatchOperation[]) => client.batch(operations.map((operation) => ({
      ...operation,
      key: scopeKey(operation.key)
    })) as BatchOperation[]),
    scan: (options: ScanOptions = {}) => client.scan({
      ...options,
      prefix: `${prefix}${options.prefix ?? ""}`
    }).then((result) => ({
      ...result,
      entries: result.entries.map((entry) => ({
        ...entry,
        key: entry.key.startsWith(prefix) ? entry.key.substring(prefix.length) : entry.key
      }))
    })),
    streamScan: async function* (options: ScanOptions = {}) {
      for await (const entry of client.streamScan({
        ...options,
        prefix: `${prefix}${options.prefix ?? ""}`
      })) {
        yield {
          ...entry,
          key: entry.key.startsWith(prefix) ? entry.key.substring(prefix.length) : entry.key
        };
      }
    },
    keys: namespaceKeys,
    scanKeys: async (options = {}) => {
      const core = client as any;
      if (typeof core.scanKeysUnder !== "function") throw new Error("scanKeys is unavailable for this namespace");
      return core.scanKeysUnder(prefix, options);
    },
    randomkey: async () => {
      const keys = await scoped.keys?.();
      return keys?.length ? keys[Math.floor(Math.random() * keys.length)] : undefined;
    },
    dbsize: async () => (await namespaceKeys()).length,
    flushall: () => flushNamespace(client, serverId),
    hset: (name, key, value, options) => client.hset(scopeKey(name), key, value, options),
    hget: (name, key) => client.hget(scopeKey(name), key),
    hdel: (name, key) => client.hdel(scopeKey(name), key),
    zset: (name, key, score, options) => client.zset(scopeKey(name), key, score, options),
    zget: (name, key) => client.zget(scopeKey(name), key),
    zdel: (name, key) => client.zdel(scopeKey(name), key),
    hgetall: (name) => client.hgetall(scopeKey(name)),
    hmget: (name, fields) => client.hmget(scopeKey(name), fields),
    hmset: (name, values, options) => client.hmset(scopeKey(name), values, options),
    hexists: (name, key) => client.hexists(scopeKey(name), key),
    hlen: (name) => client.hlen(scopeKey(name)),
    hkeys: (name) => client.hkeys(scopeKey(name)),
    hvals: (name) => client.hvals(scopeKey(name)),
    hincrby: (name, key, amount) => client.hincrby(scopeKey(name), key, amount),
    zrem: (name, key) => client.zrem(scopeKey(name), key),
    zrange: ((name: string, start: number, stop: number, options?: any) => client.zrange(scopeKey(name), start, stop, options)) as any,
    zrevrange: ((name: string, start: number, stop: number, options?: any) => client.zrevrange(scopeKey(name), start, stop, options)) as any,
    zrangebyscore: ((name: string, min: any, max: any, options?: any) => client.zrangebyscore(scopeKey(name), min, max, options)) as any,
    zrevrangebyscore: ((name: string, max: any, min: any, options?: any) => client.zrevrangebyscore(scopeKey(name), max, min, options)) as any,
    zrevrank: (name, key) => client.zrevrank(scopeKey(name), key),
    zcount: (name, min, max) => client.zcount(scopeKey(name), min, max),
    zincrby: (name, key, increment) => client.zincrby(scopeKey(name), key, increment),
    zremrangebyscore: (name, min, max) => client.zremrangebyscore(scopeKey(name), min, max),
    atomic: (request: AtomicRequest) => client.atomic(scopeAtomic(request, scopeKey)),
    cas: (key, expected, value, options) => client.cas(scopeKey(key), expected, value, options),
    rateLimit: (key, options) => client.rateLimit(scopeKey(key), options),
    zrank: (name, key) => client.zrank(scopeKey(name), key),
    zscore: (name, key) => client.zscore(scopeKey(name), key),
    zcard: (name) => client.zcard(scopeKey(name)),
    lpush: (name, values) => client.lpush(scopeKey(name), values),
    rpush: (name, values) => client.rpush(scopeKey(name), values),
    lpop: (name) => client.lpop(scopeKey(name)),
    rpop: (name) => client.rpop(scopeKey(name)),
    lrange: (name, start, stop) => client.lrange(scopeKey(name), start, stop),
    llen: (name) => client.llen(scopeKey(name)),
    lindex: (name, index) => client.lindex(scopeKey(name), index),
    sadd: (name, values) => client.sadd(scopeKey(name), values),
    srem: (name, values) => client.srem(scopeKey(name), values),
    smembers: (name) => client.smembers(scopeKey(name)),
    sismember: (name, value) => client.sismember(scopeKey(name), value),
    scard: (name) => client.scard(scopeKey(name)),
    setbit: (key, offset, value) => client.setbit(scopeKey(key), offset, value),
    getbit: (key, offset) => client.getbit(scopeKey(key), offset),
    bitcount: (key) => client.bitcount(scopeKey(key)),
    bitop: (operation, destination, keys) => client.bitop(operation, scopeKey(destination), keys.map(scopeKey)),
    bitfield: (key, operations) => client.bitfield(scopeKey(key), operations),
    pfadd: (key, values) => client.pfadd(scopeKey(key), values),
    pfcount: (keys) => client.pfcount(keys.map(scopeKey)),
    pfmerge: (destination, sources) => client.pfmerge(scopeKey(destination), sources.map(scopeKey)),
    geoadd: (key, entries) => client.geoadd(scopeKey(key), entries),
    geodist: (key, first, second, unit) => client.geodist(scopeKey(key), first, second, unit),
    geosearch: (key, longitude, latitude, radius, unit) => client.geosearch(scopeKey(key), longitude, latitude, radius, unit),
    xadd: (key, fields, id) => client.xadd(scopeKey(key), fields, id),
    xrange: (key, start, end, count) => client.xrange(scopeKey(key), start, end, count),
    xread: async (streams, count) => {
      const read = await client.xread(Object.fromEntries(Object.entries(streams).map(([key, id]) => [scopeKey(key), id])), count);
      // Name each stream as the caller did, not by its namespaced storage name.
      return read.map((stream) => ({
        ...stream,
        key: stream.key.startsWith(prefix) ? stream.key.substring(prefix.length) : stream.key
      }));
    },
    jsonset: (key, value, path) => client.jsonset(scopeKey(key), value, path),
    jsonget: (key, path) => client.jsonget(scopeKey(key), path),
    jsondel: (key, path) => client.jsondel(scopeKey(key), path),
    flush: () => flushNamespace(client, serverId),
    getAllKeys: async () => {
      const all = await client.getAllKeys();
      return all.flatMap((item) => {
        const key = unscopeStorageKey(item.key, prefix);
        return key === undefined ? [] : [{ ...item, key }];
      });
    },
    getAllKeysPage: async (options: KeyPageOptions = {}) => {
      const page = await client.getAllKeysPage({ ...options, namespace: serverId });
      return {
        ...page,
        entries: page.entries.flatMap((item) => {
          const key = unscopeStorageKey(item.key, prefix);
          return key === undefined ? [] : [{ ...item, key }];
        })
      };
    },
    stats: () => client.stats(),
    close: async () => {},
    startDashboard: async () => { throw new Error("Dashboard is unavailable on a scoped client"); },
    setCredentials: async () => { throw new Error("Credentials are server-scoped"); },
    getCredentials: async () => { throw new Error("Credentials are server-scoped"); }
  };
  return new Proxy(client, {
    get(target, property) {
      if (typeof property === "string" && property in scoped) return (scoped as any)[property];
      // Fail closed: a data operation without a namespace mapping above would
      // run against the whole keyspace, so it is refused instead.
      if (typeof property === "string" && getDataOperation(property)) {
        return async () => { throw new Error(`${property} is not available to namespaced clients`); };
      }
      const value = (target as any)[property];
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

/** The request with every key moved into the namespace; anything malformed is left for atomic() to reject. */
function scopeAtomic(request: AtomicRequest, scopeKey: (key: string) => string): AtomicRequest {
  if (!request || typeof request !== "object") return request;
  const scope = (entry: any) => entry && typeof entry === "object" && typeof entry.key === "string" ? { ...entry, key: scopeKey(entry.key) } : entry;
  return {
    ...request,
    checks: Array.isArray(request.checks) ? request.checks.map(scope) : request.checks,
    operations: Array.isArray(request.operations) ? request.operations.map(scope) : request.operations
  };
}

async function flushNamespace(client: SSDiskDBClient, serverId: string): Promise<void> {
  const core = client as SSDiskDBClient & { flushNamespace?: (id: string) => Promise<void> };
  if (core.flushNamespace) return core.flushNamespace(serverId);
  const db = (client as any).db;
  if (!db) throw new Error("Database storage is unavailable");
  const prefixes = DATA_PREFIXES.map((kind) => storagePrefix(kind, serverNamespacePrefix(serverId)));
  const dataKeys = new Set<string>();
  for (const prefix of prefixes) {
    for await (const key of db.keys({ gte: prefix, lte: `${prefix}\uffff` })) dataKeys.add(String(key));
  }
  const deletions = db.batch();
  for (const key of dataKeys) deletions.del(key);
  for await (const keyValue of db.keys({ gte: "ttl/", lte: "ttl/\uffff" })) {
    const key = String(keyValue);
    const secondSlash = key.indexOf("/", 4);
    const dataKey = secondSlash < 0 ? "" : key.substring(secondSlash + 1);
    if (dataKeys.has(dataKey)) deletions.del(key);
  }
  await deletions.write();
}
