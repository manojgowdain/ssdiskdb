export interface DataOperation {
  name: string;
  category: string;
  readOnly: boolean;
  requiresConfirmation?: boolean;
  adminOnly?: boolean;
  dashboardVisible?: boolean;
  exampleArgs: unknown[];
}

export const DATA_OPERATIONS: readonly DataOperation[] = [
  { name: "get", category: "Strings and keys", readOnly: true, exampleArgs: ["key"] },
  { name: "set", category: "Strings and keys", readOnly: false, exampleArgs: ["key", "value"] },
  { name: "setnx", category: "Strings and keys", readOnly: false, exampleArgs: ["key", "value"] },
  { name: "getset", category: "Strings and keys", readOnly: false, exampleArgs: ["key", "value"] },
  { name: "append", category: "Strings and keys", readOnly: false, exampleArgs: ["key", "suffix"] },
  { name: "strlen", category: "Strings and keys", readOnly: true, exampleArgs: ["key"] },
  { name: "del", category: "Strings and keys", readOnly: false, requiresConfirmation: true, exampleArgs: ["key"] },
  { name: "unlink", category: "Strings and keys", readOnly: false, requiresConfirmation: true, exampleArgs: ["key"] },
  { name: "exists", category: "Strings and keys", readOnly: true, exampleArgs: ["key"] },
  { name: "expire", category: "Strings and keys", readOnly: false, exampleArgs: ["key", 60_000] },
  { name: "expireat", category: "Strings and keys", readOnly: false, exampleArgs: ["key", 1_800_000_000_000] },
  { name: "pexpire", category: "Strings and keys", readOnly: false, exampleArgs: ["key", 60_000] },
  { name: "ttl", category: "Strings and keys", readOnly: true, exampleArgs: ["key"] },
  { name: "pttl", category: "Strings and keys", readOnly: true, exampleArgs: ["key"] },
  { name: "persist", category: "Strings and keys", readOnly: false, exampleArgs: ["key"] },
  { name: "type", category: "Strings and keys", readOnly: true, exampleArgs: ["key"] },
  { name: "rename", category: "Strings and keys", readOnly: false, requiresConfirmation: true, exampleArgs: ["old-key", "new-key"] },
  { name: "renamenx", category: "Strings and keys", readOnly: false, exampleArgs: ["old-key", "new-key"] },
  { name: "keys", category: "Strings and keys", readOnly: true, exampleArgs: ["user:*"] },
  { name: "randomkey", category: "Strings and keys", readOnly: true, exampleArgs: [] },
  { name: "dbsize", category: "Strings and keys", readOnly: true, exampleArgs: [] },
  { name: "mget", category: "Strings and keys", readOnly: true, exampleArgs: [["key-a", "key-b"]] },
  { name: "mset", category: "Strings and keys", readOnly: false, exampleArgs: [[["key-a", "value-a"], ["key-b", "value-b"]]] },
  { name: "msetnx", category: "Strings and keys", readOnly: false, exampleArgs: [[["key-a", "value-a"]]] },
  { name: "mdelete", category: "Strings and keys", readOnly: false, requiresConfirmation: true, exampleArgs: [["key-a", "key-b"]] },
  { name: "batch", category: "Strings and keys", readOnly: false, requiresConfirmation: true, exampleArgs: [[{ type: "set", key: "key", value: "value" }]] },
  { name: "scan", category: "Strings and keys", readOnly: true, exampleArgs: [{ prefix: "user:", limit: 100 }] },
  { name: "getAllKeys", category: "Strings and keys", readOnly: true, dashboardVisible: false, exampleArgs: [] },
  { name: "getAllKeysPage", category: "Strings and keys", readOnly: true, exampleArgs: [{ limit: 100 }] },
  { name: "stats", category: "Monitoring", readOnly: true, exampleArgs: [] },
  { name: "incr", category: "Counters", readOnly: false, exampleArgs: ["counter"] },
  { name: "decr", category: "Counters", readOnly: false, exampleArgs: ["counter"] },
  { name: "incrby", category: "Counters", readOnly: false, exampleArgs: ["counter", 2] },
  { name: "decrby", category: "Counters", readOnly: false, exampleArgs: ["counter", 2] },
  { name: "hset", category: "Hashes", readOnly: false, exampleArgs: ["profile", "role", "admin"] },
  { name: "hget", category: "Hashes", readOnly: true, exampleArgs: ["profile", "role"] },
  { name: "hdel", category: "Hashes", readOnly: false, requiresConfirmation: true, exampleArgs: ["profile", "role"] },
  { name: "hgetall", category: "Hashes", readOnly: true, exampleArgs: ["profile"] },
  { name: "hmget", category: "Hashes", readOnly: true, exampleArgs: ["profile", ["role", "team"]] },
  { name: "hmset", category: "Hashes", readOnly: false, exampleArgs: ["profile", { role: "admin" }] },
  { name: "hexists", category: "Hashes", readOnly: true, exampleArgs: ["profile", "role"] },
  { name: "hlen", category: "Hashes", readOnly: true, exampleArgs: ["profile"] },
  { name: "hkeys", category: "Hashes", readOnly: true, exampleArgs: ["profile"] },
  { name: "hvals", category: "Hashes", readOnly: true, exampleArgs: ["profile"] },
  { name: "hincrby", category: "Hashes", readOnly: false, exampleArgs: ["stats", "views", 1] },
  { name: "zset", category: "Sorted sets", readOnly: false, exampleArgs: ["scores", "alice", 10] },
  { name: "zget", category: "Sorted sets", readOnly: true, exampleArgs: ["scores", "alice"] },
  { name: "zdel", category: "Sorted sets", readOnly: false, requiresConfirmation: true, exampleArgs: ["scores", "alice"] },
  { name: "zrem", category: "Sorted sets", readOnly: false, requiresConfirmation: true, exampleArgs: ["scores", "alice"] },
  { name: "zrange", category: "Sorted sets", readOnly: true, exampleArgs: ["scores", 0, -1] },
  { name: "zrank", category: "Sorted sets", readOnly: true, exampleArgs: ["scores", "alice"] },
  { name: "zscore", category: "Sorted sets", readOnly: true, exampleArgs: ["scores", "alice"] },
  { name: "zcard", category: "Sorted sets", readOnly: true, exampleArgs: ["scores"] },
  { name: "lpush", category: "Lists", readOnly: false, exampleArgs: ["events", ["created"]] },
  { name: "rpush", category: "Lists", readOnly: false, exampleArgs: ["events", ["created"]] },
  { name: "lpop", category: "Lists", readOnly: false, requiresConfirmation: true, exampleArgs: ["events"] },
  { name: "rpop", category: "Lists", readOnly: false, requiresConfirmation: true, exampleArgs: ["events"] },
  { name: "lrange", category: "Lists", readOnly: true, exampleArgs: ["events", 0, -1] },
  { name: "llen", category: "Lists", readOnly: true, exampleArgs: ["events"] },
  { name: "lindex", category: "Lists", readOnly: true, exampleArgs: ["events", 0] },
  { name: "sadd", category: "Sets", readOnly: false, exampleArgs: ["roles", ["reader"]] },
  { name: "srem", category: "Sets", readOnly: false, requiresConfirmation: true, exampleArgs: ["roles", ["reader"]] },
  { name: "smembers", category: "Sets", readOnly: true, exampleArgs: ["roles"] },
  { name: "sismember", category: "Sets", readOnly: true, exampleArgs: ["roles", "reader"] },
  { name: "scard", category: "Sets", readOnly: true, exampleArgs: ["roles"] },
  { name: "setbit", category: "Bit operations", readOnly: false, exampleArgs: ["flags", 0, 1] },
  { name: "getbit", category: "Bit operations", readOnly: true, exampleArgs: ["flags", 0] },
  { name: "bitcount", category: "Bit operations", readOnly: true, exampleArgs: ["flags"] },
  { name: "bitop", category: "Bit operations", readOnly: false, exampleArgs: ["OR", "combined", ["flags-a", "flags-b"]] },
  { name: "bitfield", category: "Bit operations", readOnly: false, exampleArgs: ["flags", [{ operation: "GET", offset: 0 }]] },
  { name: "pfadd", category: "Exact-member sets", readOnly: false, exampleArgs: ["unique", ["member-a"]] },
  { name: "pfcount", category: "Exact-member sets", readOnly: true, exampleArgs: [["unique"]] },
  { name: "pfmerge", category: "Exact-member sets", readOnly: false, exampleArgs: ["combined", ["unique-a", "unique-b"]] },
  { name: "geoadd", category: "Geospatial", readOnly: false, exampleArgs: ["places", [{ longitude: -122.4, latitude: 37.8, member: "office" }]] },
  { name: "geodist", category: "Geospatial", readOnly: true, exampleArgs: ["places", "office", "home", "km"] },
  { name: "geosearch", category: "Geospatial", readOnly: true, exampleArgs: ["places", -122.4, 37.8, 10, "km"] },
  { name: "xadd", category: "Streams", readOnly: false, exampleArgs: ["events", { type: "created" }] },
  { name: "xrange", category: "Streams", readOnly: true, exampleArgs: ["events", "-", "+", 100] },
  { name: "xread", category: "Streams", readOnly: true, exampleArgs: [{ events: "0-0" }, 100] },
  { name: "jsonset", category: "JSON", readOnly: false, exampleArgs: ["document", { active: true }] },
  { name: "jsonget", category: "JSON", readOnly: true, exampleArgs: ["document"] },
  { name: "jsondel", category: "JSON", readOnly: false, requiresConfirmation: true, exampleArgs: ["document", "$.active"] },
  { name: "flush", category: "Administration", readOnly: false, requiresConfirmation: true, adminOnly: true, exampleArgs: [] },
  { name: "flushall", category: "Administration", readOnly: false, requiresConfirmation: true, adminOnly: true, exampleArgs: [] }
] as const;

const operationsByName = new Map<string, DataOperation>(
  DATA_OPERATIONS.map((operation) => [operation.name, operation])
);

export function getDataOperation(name: string): DataOperation | undefined {
  return operationsByName.get(name);
}
