# SSDiskDB API Reference

This reference describes this repository's Node.js API. SSDiskDB is a
LevelDB-backed key-value store with Redis-inspired method names; it is not a
Redis-compatible server. Return values, key identity, expiration, and transport
coverage differ from Redis.

## Connect

```ts
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data/ssdiskdb" });
try {
  await db.set("user:42", { active: true });
  console.log(await db.get("user:42"));
} finally {
  await db.close();
}
```

`connect(pathOrOptions?, options?)` returns an `SSDiskDBClient`. Local storage
uses LevelDB and is owned by one process. Remote connections can use
`remoteUrl`, `grpcTarget`, or supported `ssdiskdb://` connection URIs. Remote
connections require an API key and server ID. See the connect-options table in
[`readme.md`](../readme.md#connect-options).

## Strings and key operations

| Method | Signature / result |
|---|---|
| `set` | `set(key, value, { ttl? })`; resolves to `1`. Values are JSON-compatible or `Buffer`. |
| `get` | `get(key)`; decoded value or `undefined`. |
| `setnx` | `setnx(key, value, options?)`; `1` when written, otherwise `0`. |
| `getset` | `getset(key, value, options?)`; previous value or `undefined`. |
| `append`, `strlen` | Append a String; return new UTF-8 byte length or current byte length. |
| `del`, `unlink` | Remove a String key; currently resolve to `1`, including when absent. |
| `exists` | Whether a live String key exists. |
| `expire`, `pexpire` | Set an expiration in milliseconds; return a boolean. |
| `expireat` | Set an absolute Unix timestamp in milliseconds. |
| `ttl`, `pttl` | Remaining milliseconds; `-2` means absent/expired and `-1` means no expiration. |
| `persist` | Remove String-key expiration; boolean result. |
| `type` | Reports the String-key type; other collection families are not consistently unified. |
| `rename`, `renamenx` | Rename a String key; `renamenx` only writes if the destination is absent. |
| `keys(pattern?)`, `randomkey`, `dbsize` | String-oriented key helpers; they do not enumerate all advanced namespaces consistently. |
| `flush`, `flushall` | Flush the database. Remote HTTP `flush` is scoped to the authenticated server ID. |

These are SSDiskDB semantics, not Redis return/error semantics. Wrong types and
invalid inputs may reject with JavaScript errors.

## Bulk operations, scans, and metrics

- `mget(keys)` returns values in input order; missing entries are `undefined`.
- `mset(entries)` accepts `[key, value]` tuples or `{ key, value, ttl? }`
  objects.
- `msetnx(entries)` writes only when all target String keys are absent.
- `mdelete(keys)` deletes multiple String keys.
- `batch(operations)` accepts String `set` and `delete` operations and commits
  with a LevelDB batch.
- `scan({ prefix?, limit?, cursor? })` pages String records. Limits are 1 to
  5000; cursors are opaque.
- `streamScan(options?)` yields String records across pages.
- `stats()` returns cumulative reads, writes, deletes, expired keys, cache
  hits/misses, bytes, TTL cleanup counters, active connections, and an
  operations-per-second value. Counters are process-wide, not per namespace.

### Paginated all-type key listing

`getAllKeysPage({ cursor?, limit?, search?, type?, namespace? })` pages through
all recognized data storage prefixes without first materializing the full
database:

```ts
const page = await db.getAllKeysPage({ limit: 100, type: "hash" });
console.log(page.entries); // [{ key: "h:profile:role", value: "admin" }, ...]
if (page.cursor) {
  const next = await db.getAllKeysPage({ limit: 100, cursor: page.cursor });
}
```

The `limit` is 1 to 500. The cursor is an opaque raw-storage position and should
be reused only for continued traversal of the same database. `search` matches
the raw storage key case-insensitively. Supported `type` filters are `string`,
`hash`, `zset`, `list`, `set`, `exact-set`, `geospatial`, `stream`, and `json`.
`namespace` filters for `Local` or a remote server ID; `all` disables it.
Bitmap records use String storage and are reported as `string`. This API is
for inspection; it does not make `DEL`, `TYPE`, `KEYS`, or `DBSIZE` fully
type-aware.

## Hashes

`hset(name, field, value, options?)`, `hget(name, field)`,
`hdel(name, field)`, `hgetall(name)`, `hmget(name, fields)`,
`hmset(name, values, options?)`, `hexists(name, field)`, `hlen(name)`,
`hkeys(name)`, `hvals(name)`, and `hincrby(name, field, amount)` are available
locally and through HTTP RPC. Data is field-oriented in the current storage
model. This is not a complete Redis Hash implementation.

## Lists and Sets

- Lists: `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, `lindex`.
- Sets: `sadd`, `srem`, `smembers`, `sismember`, `scard`.

These APIs are available locally and through HTTP RPC. Values are serialized as
whole collections; list/set algebra, blocking operations, and Redis type
metadata are absent. gRPC does not currently implement these methods.

## Sorted Sets

`zset`, `zget`, `zdel`, `zrem`, `zrange`, `zrevrange`, `zrangebyscore`,
`zrevrangebyscore`, `zcount`, `zrank`, `zrevrank`, `zscore`, `zcard`, `zincrby`
and `zremrangebyscore` are available locally, over HTTP RPC and gRPC (generic
`Call`). Range methods take `{ withScores }`; score ranges also `{ offset, count }`
and bounds such as `"(5"`, `"-inf"`, `"+inf"`. Members are ordered by a score
index (`zs:` rows); equal scores order by member bytes. Lexicographic ranges
and set algebra are not implemented; scores must be finite.

## Bit operations and exact-member sets

- Bitmap-like: `setbit`, `getbit`, `bitcount`, and `bitop` (`AND`, `OR`, `XOR`).
- `bitfield` supports `GET`, `SET`, and `INCRBY` on individual bit offsets;
  it does not implement Redis integer widths, signedness, or overflow rules.
- `pfadd`, `pfcount`, and `pfmerge` store exact serialized members. This is not
  probabilistic HyperLogLog and storage grows with cardinality.

These APIs are local and HTTP RPC features. They are not included in the gRPC
contract or RESP command set.

## Geospatial, Streams, and JSON

- Geospatial: `geoadd`, `geodist`, `geosearch`. Distance uses the implemented
  Haversine calculation; this is not full Redis GEO indexing or command parity.
- Streams: `xadd`, `xrange`, `xread`. Consumer groups, ACK, blocking reads,
  trimming, and full Stream ID validation are absent.
- JSON: `jsonset`, `jsonget`, `jsondel`. The implementation supports whole
  documents and simple paths, not RedisJSON path syntax or module behavior.

These methods are local and HTTP RPC features; gRPC and RESP do not expose them.

## Transactions and Pub/Sub

- `atomic({ checks, operations })` applies writes to string keys and hash fields
  only if every check (`exists` / `equals`) holds, as one LevelDB batch, with
  every involved key locked. `cas(key, expected, value, { ttl })` is a
  compare-and-set on top of it. Both are catalog operations (HTTP RPC, gRPC,
  `db call`), namespaced for remote callers.
- `multi`, `exec`, `discard`, `watch`, and `unwatch` are local-only. Queuing is
  instance-scoped and `exec` is not atomic (no rollback).
- `publish`, `subscribe`, `unsubscribe`, `psubscribe`, `punsubscribe`,
  `pubsubChannels`, and `pubsubNumsub` use an in-process broker. There is no
  cross-process delivery. Remote HTTP callbacks are explicitly unsupported.

MULTI/EXEC and Pub/Sub are intentionally omitted from the Data Operations and
`db call` catalog because transaction state and callback lifecycles do not fit
a stateless request.

## Management methods

`getAllKeys()` returns every decoded record as an unpaged array and can consume
large amounts of memory. Prefer `getAllKeysPage()` for interactive use.

Local clients also provide `setCredentials`, `getCredentials`,
`startDashboard`, `startGrpcServer`, `startRespServer`, `flush`, and `close`.
Credential and lifecycle methods are not exposed through HTTP RPC.

## Transport summary

| Transport | Surface |
|---|---|
| Local Node.js | Public client API, including experimental/local-only methods. |
| HTTP RPC | SSDiskDB action/argument RPC with a server-side method allowlist and namespace wrapper. It is not generic REST. |
| gRPC | `proto/ssdiskdb.proto`: typed RPCs for String, bulk/batch, basic Hash/Sorted Set, scan, paginated key listing, metrics and flush, plus a generic `Call` RPC for every other catalog method. Transactions and Pub/Sub explicitly reject as unsupported. |
| RESP | Limited RESP2 array/bulk-string command subset: PING, ECHO, SELECT 0, String/TTL/counter/bulk reads, basic Hash/List/Set/Sorted Set, PUBLISH, KEYS, DBSIZE, FLUSHDB/FLUSHALL, QUIT. No RESP3, subscriptions, ACL, or full Redis handshake/command support. |

For the full feature and semantics matrix, see
[`DOCUMENTATION_FEATURE_MATRIX.md`](DOCUMENTATION_FEATURE_MATRIX.md) and
[`REDIS_PARITY_MATRIX.md`](REDIS_PARITY_MATRIX.md).

## Added in 0.5

- `new SSDiskDB(path?, options?)` (default export): the native API as a class
  that opens lazily; `open()`, `close()`, `client()`; `SSDiskDB.connect === connect`.
- `scanKeys({ cursor, match, count, type })`: cursor-based listing of key names
  of every type (Redis `SCAN`).
- Connect options `storage` (`durability`, `readOnly`, `minFreeBytes`, LevelDB
  tuning) and `backup` (scheduled backups with retention). Cache options
  `policy`, `maxBytes`, `negativeTtl`, `admission`.
- Local maintenance methods (not reachable over HTTP RPC, gRPC or RESP):
  `health`, `info`, `metricsText`, `checkIntegrity`, `compact`,
  `setReadOnly`, `cacheStats`, `cacheInvalidate`, `cacheWarm`, `backup`,
  `restore`, `backupNow`, `backupStatus`, `exportData`, `importData`.
- `stats()` adds `errors`, `readLatency`, `writeLatency`, per-operation
  `operations`, `uptimeMs` and `unsupportedCommands`.
- `hmset` is one atomic batch; `hmget` one storage read.
- Exports from `core/backup.ts` (`verifyBackup`, `listBackups`, `pruneBackups`,
  `BackupScheduler`) and `core/migrate/redis.ts` (`migrateRedis`,
  `verifyRedisMigration`, `analyzeRedisCommands`) are used by the CLI.
