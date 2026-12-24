# SSDiskDB

[![CI](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml/badge.svg)](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml)
[Docs](https://ssdiskdb.js.org) ·
[For AI agents](https://ssdiskdb.js.org/ai/) ·
[GitHub](https://github.com/manojgowdain/ssdiskdb) ·
[npm](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) ·
[JSR](https://jsr.io/@manojgowdain/ssdiskdb) ·
[Blog](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching) ·
[Manoj Gowda](https://manojgowda.in/)

**Persistent Storage. Intelligent Caching.**

SSDiskDB is a disk-first key-value database built on LevelDB, offering
persistent storage, intelligent caching, multiple data structures and
Redis-compatible connectivity. Use it in-process with the native API
(recommended), connect to a server over HTTP, HTTPS or gRPC, or point an
existing Redis library at it: the server speaks the Redis protocol. Python and
Go have clients of their own, and every other language can use the HTTP API. It includes TTLs on every type, atomic
batches and compare-and-set, an LRU/LFU cache, consistent encrypted backups,
health and integrity checks, Prometheus metrics, a dashboard and a CLI.

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("user:1", "Manoj");
console.log(await db.get("user:1")); // "Manoj"
```

**Documentation: <https://ssdiskdb.js.org>.** Using an AI coding agent? Ask it
to "read <https://ssdiskdb.js.org/ai/> and integrate SSDiskDB".

## Why SSDiskDB

What if your server's SSD could become your cache? The usual cache lives in
RAM (`Application → Redis / RAM → Database`). RAM is extremely fast, but it
gets expensive as the cached data grows. SSDiskDB keeps reusable data on the
server's SSD or NVMe instead:

```text
Application → SSDiskDB → optional cache (RAM) → LevelDB → SSD / NVMe
```

- **RAM** for hot data, through an optional cache (LRU or LFU, bounded by entries and bytes).
- **SSD** for the larger body of reusable data. It survives restarts and
  doesn't have to fit in memory.
- **Your primary database** stays the source of truth.

```text
API request → SSDiskDB: cache hit? → yes → return the data
                                   → no  → query the primary database
                                           → store the result in SSDiskDB with a TTL
                                           → return the data
```

Use SSDiskDB as persistent storage, as a cache in front of your primary
database, or as the home of data that has outgrown RAM. Coming from Redis?
Keep your Redis client and see [Redis compatibility and migration](#redis-compatibility-and-migration). See
[Caching with SSDiskDB](https://ssdiskdb.js.org/use-cases/caching/), and the blog post
[SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching) for the idea behind it.

This guide documents the `@manojgowdain/ssdiskdb` API, including the 0.5
additions summarized in [What's new in 0.5](#whats-new-in-05). Upgrading from
0.4? Read [Upgrade to 0.5](https://ssdiskdb.js.org/guides/upgrade-to-0-5/).
Upgrading from 0.3? Read [Upgrading to 0.4](#upgrading-to-04) first: 0.4 rewrites some keys
once when it opens an existing database folder, and a few calls behave
differently. Known gaps are listed in
[IMPLEMENTATION_STATUS.md](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/IMPLEMENTATION_STATUS.md).

GitHub shows this repository version of the guide. npm and JSR display the
README included in their published package version; their pages will show this
expanded guide after a new package release.

## What's new in 0.5

| Area | Added | Docs |
| --- | --- | --- |
| Native API | `new SSDiskDB(path?, options?)` default export (opens lazily); `connect()` unchanged | [Node.js API](https://ssdiskdb.js.org/sdks/nodejs/) |
| Sorted sets | Score index; `zrevrange`, `zrangebyscore`, `zrevrangebyscore`, `zrevrank`, `zcount`, `zincrby`, `zremrangebyscore`, `withScores` | [Sorted sets](https://ssdiskdb.js.org/features/sorted-sets/) |
| Transactions | `atomic({ checks, operations })` all-or-nothing batches, `cas()` | [Transactions](https://ssdiskdb.js.org/features/transactions/) |
| Rate limiting | `rateLimit(key, { limit, period, burst?, cost? })` token bucket (GCRA), shared by every server | [Rate limiting](https://ssdiskdb.js.org/features/rate-limiting/) |
| Hashes | Atomic `hmset`, single-read `hmget` | [Hashes](https://ssdiskdb.js.org/features/hashes/) |
| Cache | LFU, byte bound, negative caching, second-hit admission, `cacheWarm`, `cacheInvalidate`, `cacheStats` | [Cache](https://ssdiskdb.js.org/features/in-memory-cache/) |
| Backups | `backup`, `restore`, `exportData`, `importData`, scheduled backups with retention, gzip + AES-256-GCM | [Backup and restore](https://ssdiskdb.js.org/features/backup-restore/) |
| Storage | `storage.durability` (`sync`), read-only mode, `health`, `info`, `checkIntegrity`, `compact`, LevelDB tuning | [Storage and durability](https://ssdiskdb.js.org/architecture/storage-durability/) |
| Monitoring | Per-operation p50/p95/p99, errors, `metricsText()`, `GET /metrics` | [Monitoring](https://ssdiskdb.js.org/monitoring/) |
| Keys | `scanKeys({ cursor, match, count, type })` | |
| Redis | RESP2 and RESP3, `WATCH`/`MULTI`/`EXEC`, pub/sub, blocking commands, sign-in per server ID, binary-safe values, `ssdiskdb migrate` | [Redis compatibility](https://ssdiskdb.js.org/resp/), [Migrate from Redis](https://ssdiskdb.js.org/guides/migrate-from-redis/) |
| CLI | `info`, `health`, `check`, `compact`, `readonly`, `repair`, `backup`, `verify`, `restore`, `export`, `import`, `scan`, `migrate` | [CLI](https://ssdiskdb.js.org/cli/) |

## Redis compatibility and migration

Existing Redis applications can connect with their Redis client:

```bash
npx ssdiskdb start --resp-port 6379    # 'ssdiskdb service install' opens it for you
```

```js
import { createClient } from "redis";
// Sign in as a server ID to share its keys with the other clients.
const client = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
await client.connect();
```

SSDiskDB implements most Redis commands, but not Lua scripts (see the
[command list](https://ssdiskdb.js.org/resp/)). Find out what your application
needs and move its data:

```bash
npx ssdiskdb migrate commands --source redis://localhost:6379
npx ssdiskdb migrate redis --source redis://localhost:6379 --target redis://localhost:6380 --verify --report migration.json
```

New code should use the native API, which has every feature.

## Contents

- [Why SSDiskDB](#why-ssdiskdb)
- [Install](#install)
- [Quick start](#quick-start)
- [Connect options](#connect-options)
- [API reference](#api-reference)
- [TTL / Expiration](#ttl--expiration)
- [Bulk operations and scans](#bulk-operations-and-scans)
- [Hash and Sorted Set methods](#hash-and-sorted-set-methods)
- [gRPC server and client](#grpc-server-and-client)
- [Authentication, authorization, and namespaces](#authentication-authorization-and-namespaces)
- [TLS](#tls)
- [Dashboard](#dashboard)
- [CLI reference](#cli-reference)
- [Storage format and compatibility](#storage-format-and-compatibility)
- [Performance, cache, and metrics](#performance-cache-and-metrics)
- [Deno and JSR](#deno-and-jsr)
- [Architecture](#architecture)
- [Migration and compatibility](#migration-and-compatibility)
  - [Upgrading to 0.4](#upgrading-to-04)
- [Development and benchmarks](#development-and-benchmarks)

## Install

### Node.js / npm

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

The package provides TypeScript declarations and both ESM and CommonJS
entrypoints.

### Option 1 — Native

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | bash
```

Then:

```bash
ssdiskdb start
```

Dashboard: <code>http://localhost:8971</code>

### Option 2 — Docker Compose

```bash
git clone https://github.com/manojgowdain/ssdiskdb.git
cd ssdiskdb
docker compose up -d --build
```

Dashboard: <code>http://localhost:8971</code>

> SSDiskDB's Docker installation builds the image locally from the GitHub
> repository. It does not require Docker Hub.

### One-line Docker Install

```bash
curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash
```

```ts
import { connect } from "@manojgowdain/ssdiskdb";
```

```js
const { connect } = require("@manojgowdain/ssdiskdb");
```

The command-line executable remains `ssdiskdb`:

```bash
npx ssdiskdb --help
```

### Deno / JSR

```bash
deno add jsr:@manojgowdain/ssdiskdb@0.5.1
```

```ts
import { connect } from "jsr:@manojgowdain/ssdiskdb@0.5.1";
```

See [Deno and JSR](#deno-and-jsr) for the native LevelDB limitation observed on
Windows.

## Quick start

```ts
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(); // Opens ./ssdb-local-db
try {
  await db.set("user:42", { name: "Manoj", active: true });
  const user = await db.get("user:42");
  console.log(user); // { name: "Manoj", active: true }
} finally {
  await db.close();
}
```

Pass a directory path to select a database location:

```ts
const db = await connect("./data/ssdiskdb");
```

Call `close()` when the process is finished with the client. It stops the TTL
worker, closes owned servers and then closes local LevelDB, or closes resources
held by the remote client.

## Connect options

The public factory is:

```ts
connect(pathOrOptions?: string | ConnectOptions, options?: ConnectOptions): Promise<SSDiskDBClient>
```

When the first argument is a string, it is either a storage path or a supported
connection URI. The optional second argument supplies extra options. When the
first argument is an object, pass the settings there.

| Option             | Type                | Default / use                                                                                   |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------- |
| `storagePath`      | `string`            | `./ssdb-local-db`; local LevelDB directory. Also accepts a supported connection URI.            |
| `encryptionKey`    | —                   | Removed. Passing it throws; see [Removed client-side encryption](#removed-client-side-encryption). |
| `startDashboard`   | `boolean`           | `false`; start the dashboard for this client.                                                   |
| `dashboardPort`    | `number`            | `8971`; dashboard HTTP port.                                                                    |
| `remoteUrl`        | `string`            | No legacy HTTP connection. Example: `http://127.0.0.1:8971`.                                    |
| `grpcTarget`       | `string`            | No gRPC connection. Example: `127.0.0.1:8972`.                                                  |
| `apiKey`           | `string`            | Required for remote connections.                                                                |
| `serverId`         | `string`            | `Local`; registered remote client identity.                                                     |
| `grpcTls`          | TLS options object  | No TLS; accepts `rootCert`, `serverName`, and optional mTLS `privateKey`/`certChain`.           |
| `requestTimeoutMs` | `number`            | `5000`; gRPC unary RPC deadline.                                                                |
| `ttl`              | `TTLOptions`        | TTL cleanup defaults: 1000 ms interval and batch size 500.                                      |
| `cache`            | `CacheOptions`      | Disabled by default; optional bounded LRU cache.                                                |
| `startGrpcServer`  | `boolean`           | `false`; start a gRPC listener when opening a local DB.                                         |
| `grpc`             | `GrpcServerOptions` | Server bind/TLS/message/batch configuration.                                                    |
| `dashboardTls`     | `{ key, cert }`     | No TLS; serve the dashboard over HTTPS with this PEM key and certificate.                      |
| `startRespServer`  | `boolean`           | `false`; start the Redis protocol listener configured by `resp` (see [Redis protocol](#redis-protocol-and-pubsub)). |
| `limits`           | `DatabaseLimits`    | `{ maxBitOffset: 2 ** 26 }`; bit offsets at or above `maxBitOffset` are refused.             |

The TypeScript declarations also include `username` and `password` in
`ConnectOptions` for compatibility, but `connect()` does not consume those
fields. Use dashboard login or the `credentials` CLI command to manage dashboard
credentials.

## API reference

`connect()` returns an `SSDiskDBClient`. Unless noted, the methods below are
asynchronous and available on local and remote clients. Some management methods
are local-only; these differences are called out.

### String / key-value methods

| Method                      | Behavior                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `set(key, value, options?)` | Store a JSON-compatible value or Node `Buffer`. Options: `ttl`, `nx` (only if absent), `xx` (only if present), `keepTtl` (keep the current expiry), `get` (resolve to the previous value). Resolves to `1`, or `0` when `nx`/`xx` skipped the write. |
| `get(key)`                  | Return the decoded value, or `undefined` if missing/expired.                                                                     |
| `del(key, options?)`        | Delete the key whatever its type (string, hash, list, set, sorted set, stream, JSON, ...) with its TTL index entries. `{ type: "list" }` deletes only that type when one name holds several. Resolves to `1` if a live key was removed, otherwise `0`. |
| `exists(key)`               | `true` for a live key of any type, otherwise `false`.                                                                            |
| `incr(key, amount?)`        | Add an integer `amount` (default `1`) to an integer counter; a missing key starts at `0`. Resolves to the new value. A stored value that is not an integer, a non-integer amount, or a result beyond ±(2^53 − 1) is an error and leaves the value unchanged. |
| `decr(key, amount?)`        | Subtract an integer `amount` (default `1`), with the same rules as `incr`. |
| `incrby(key, amount)` / `decrby(key, amount)` | `incr`/`decr` with a required integer amount. |
| `setnx(key, value, options?)` | Set a String only when the key is absent. |
| `getset(key, value, options?)` | Replace a String and return the previous value. |
| `append(key, value)` / `strlen(key)` | Append a UTF-8 String or return its byte length. |
| `expire(key, ttlMs)`        | Set or replace the key's TTL, whatever its type (for a hash or sorted set, every field or member). Returns `false` if it does not exist and `true` if expiration was set. |
| `ttl(key)`                  | Remaining milliseconds until the key is gone (a hash or sorted set: until its last field expires); `-2` means missing/expired, `-1` means no expiry, and `>= 0` is time remaining. |
| `persist(key)`              | Remove expiration from every part of the key. Returns `false` if missing or already persistent; otherwise `true`.                |

`del()` and `unlink()` return `0` for a key that does not exist. TTL values use
milliseconds. A negative, infinite, or non-numeric TTL is rejected; `0` makes
the key immediately expired.

### Bulk and scan methods

| Method                 | Behavior                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `mget(keys)`           | Read multiple String keys in input order. Missing/expired items appear as `undefined`.                                                |
| `mset(entries)`        | Write multiple String keys in one LevelDB batch. Returns the number of unique keys written.                                           |
| `mdelete(keys)`        | Delete multiple String keys in one LevelDB batch. Duplicate input keys are deduplicated. Returns the number of unique keys requested. |
| `batch(operations)`    | Atomically apply String `set` and `delete` operations in one LevelDB batch. Returns the number of final unique-key operations.        |
| `scan(options?)`       | Fetch one bounded page of String records matching a prefix; returns `{ entries, cursor }`.                                            |
| `streamScan(options?)` | Async iterable of matching `{ key, value }` entries, fetched page by page.                                                            |
| `getAllKeysPage(options?)` | Fetch a bounded page across recognized data prefixes, with search, type, and namespace filters.                                      |

### Redis-like APIs (partial compatibility)

The local API includes Redis-inspired method names, but it is not a drop-in
Redis replacement. Method behavior, key typing, expiration, command return
values, and transport coverage differ from Redis. See the [parity matrix](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/REDIS_PARITY_MATRIX.md)
before using these methods in a Redis migration.

| Area | Methods |
|---|---|
| Keys | `type`, `unlink`, `rename`, `renamenx`, `expireat`, `pexpire`, `pttl`, `keys`, `randomkey`, `dbsize`, `flushall` |
| Hashes | `hgetall`, `hmget`, `hmset`, `hexists`, `hlen`, `hkeys`, `hvals`, `hincrby` |
| Lists | `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, `lindex` |
| Sets | `sadd`, `srem`, `smembers`, `sismember`, `scard` |
| Sorted sets | `zrem`, `zrange`, `zrevrange`, `zrangebyscore`, `zrevrangebyscore`, `zrank`, `zrevrank`, `zscore`, `zcard`, `zcount`, `zincrby`, `zremrangebyscore` |

These are API-level conveniences backed by SSDiskDB's existing storage layout,
not a promise of Redis command conformance.

`keys`, `dbsize`, `randomkey` and `type` cover every data type, and a hash or
sorted set counts as one key. `type` returns `string`, `hash`, `zset`, `list`,
`set`, `pf`, `geo`, `stream`, `json` or `none`. On a local client they cover
the local keyspace and leave out remote servers' namespaces; on a remote client
they cover that client's own namespace.

Every catalog method (`ssdiskdb db methods` lists them) works over gRPC and the
remote HTTP transport. MULTI/EXEC/WATCH and Pub/Sub are local-only.

### Advanced data types

The client also provides experimental, partial implementations of:

- Bits: `setbit`, `getbit`, `bitcount`, `bitop`, `bitfield`. Offsets are
  integers below `limits.maxBitOffset` (default 2^26, 8 MB of bits); others are a
  `RangeError`.
- Exact sets with a HyperLogLog-style API (counts are exact): `pfadd`,
  `pfcount`, `pfmerge`. `pfmerge(destination, sources)` keeps the
  destination's own members and its TTL.
- Geo: `geoadd`, `geodist`, `geosearch`. Longitude must be within ±180 and
  latitude within ±85.05112878 (the range Redis accepts); other coordinates are a
  `RangeError`.
- Streams: `xadd`, `xrange`, `xread`. IDs are `<ms>-<seq>`. Automatic IDs never
  go backwards, even when the clock does; an explicit ID (or `<ms>-*`) must be
  greater than the last entry's. `xrange` bounds are inclusive (`-`, `+`, an ID,
  a bare `<ms>`, or `(` before an ID for exclusive). `xread` returns the entries
  after the given ID, and `$` returns none of those already in the stream.
  Malformed IDs are a `TypeError`.
- JSON: `jsonset`, `jsonget`, `jsondel`. A path is `$` (the whole document) or
  `$.a.b` (own properties, dot-separated; array indexes are numbers such as
  `$.items.0`). `__proto__`, `constructor` and `prototype` segments are a
  `TypeError`. Deleting an array element removes it, so the array gets shorter.

### Redis protocol and Pub/Sub

Start the Redis protocol listener (RESP2 and RESP3) alongside local storage. The listener binds to
loopback by default. Non-loopback binds require both a password and TLS key
and certificate:

```ts
const db = await connect({
  storagePath: "./data",
  startRespServer: true,
  resp: { host: "127.0.0.1", port: 6379 }
});
```

The CLI accepts `--resp-port`, `--resp-host`, `--resp-password`, `--resp-key`,
`--resp-cert` and `--resp-ca` (or the corresponding `SSDISKDB_RESP_*`
environment variables). RESP is disabled in Docker Compose by default. The TCP
server is single-process and does not implement Lua, Redis ACLs, database
selection beyond database 0 or client tracking. A client that signs in with
`redis://<server-id>:<api-key>@host` works inside that server ID's namespace.

The full command list and the differences from Redis are on
<https://ssdiskdb.js.org/resp/>; `COMMAND LIST` returns it from a running
server. It covers the connection handshake (`HELLO 2` and `HELLO 3`,
`CLIENT`, `INFO`), strings, keys and expiry, `SCAN`, hashes, lists, sets,
sorted sets, streams, geospatial commands, JSON, `WATCH`/`MULTI`/`EXEC`,
publish and subscribe, and blocking commands such as `BLPOP` and
`XREAD BLOCK`. Unsupported commands answer
`ERR unknown command` and are counted in `stats().unsupportedCommands`.
Values that are not valid UTF-8 are stored as raw bytes. Inline commands, such as `PING` typed
into `nc`, work too. A connection that sends an HTTP request line or `Host:`
header is closed before anything else it sent runs, so a web page cannot use
the listener.

In-process Pub/Sub is available locally through `publish`, `subscribe`,
`unsubscribe`, `psubscribe`, `punsubscribe`, `pubsubChannels`, and
`pubsubNumsub`. It reaches Redis clients subscribed over the Redis protocol,
but not HTTP or gRPC clients.
`subscribe()` resolves to a handle whose `unsubscribe()` removes only that
listener; `unsubscribe(channel)` removes every listener this client added to
the channel and resolves to how many it removed.

For writes that must be all-or-nothing, use `atomic({ checks, operations })`
or `cas(key, expected, value)`: they commit one LevelDB batch with every
involved key locked ([Transactions](https://ssdiskdb.js.org/features/transactions/)).

`MULTI`/`EXEC`/`WATCH` do not provide atomic transaction guarantees. Between `multi()` and `exec()`, every write method on
that client resolves to `"QUEUED"` and runs at `exec()`, in order; reads run at
once and do not see the queued writes. `discard()` drops the queue. Calls from
other clients and transports are never queued. Do not use transactions for
concurrent or correctness-critical workloads. Detailed limitations are in
[IMPLEMENTATION_STATUS.md](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/IMPLEMENTATION_STATUS.md).

### Hash and Sorted Set methods

| Method                                | Behavior                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| `hset(name, field, value, options?)`  | Set a Hash field value; accepts `{ ttl }` for this field record.              |
| `hget(name, field)`                   | Read one Hash field, or `undefined` when absent/expired.                      |
| `hdel(name, field)`                   | Delete one Hash field; `1` if it existed, otherwise `0`.                      |
| `zset(name, member, score, options?)` | Store a numeric score for a member; accepts `{ ttl }` for this member record. |
| `zget(name, member)`                  | Read the member score, or `undefined` when absent/expired.                    |
| `zdel(name, member)`                  | Delete one Sorted Set member; `1` if it existed, otherwise `0`.               |

Hash and sorted-set names may contain `:`: `hset("a:b", "c", 1)` and
`hset("a", "b:c", 1)` are different records. The whole-hash and ranking methods
(`hgetall`, `hmset`, `hlen`, `zrange`, `zrank`, ...) are listed under
[Redis-like APIs](#redis-like-apis-partial-compatibility). Scores must be finite
numbers. `expire()`, `ttl()` and `persist()` act on the whole key, every field
or member of it; a single hash field or sorted-set member gets its own TTL
through the `ttl` option of `hset`/`zset`.

```ts
await db.incr("page:views");
await db.incr("page:views", 4);

await db.hset("user:123", "name", "Manoj");
const name = await db.hget("user:123", "name");
await db.hdel("user:123", "name");

await db.zset("leaderboard", "user:123", 98.5);
const score = await db.zget("leaderboard", "user:123");
await db.zdel("leaderboard", "user:123");
```

### Management and lifecycle methods

| Method                                                        | Behavior and availability                                                                                                                                  |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stats()`                                                     | Snapshot runtime operation, byte, cache, expiration, and cleanup counters.                                                                                 |
| `getAllKeys()`                                                | Return all non-expired records as `{ key, value }[]`, including internal type prefixes. Materializes the full result; prefer `getAllKeysPage()` for interactive browsing. |
| `getAllKeysPage(options?)`                                    | Bounded all-type listing; limits are 1 to 500 and the cursor is opaque.                                                              |
| `flush()`                                                     | Remove data and TTL-index records while retaining `config:` settings. This is destructive to stored application records.                                   |
| `startDashboard(port?, tls?)`                                 | Start the dashboard on `port` (default `8971`); over HTTPS when `tls` gives `{ key, cert }`.                                                                |
| `startGrpcServer(options?)`                                   | Local client only. Start one gRPC server and return its bound address. Remote clients reject this method.                                                  |
| `setCredentials(username, passwordHash)` / `getCredentials()` | Local management methods for dashboard admin credentials. CLI hashes a new password before storing it. Remote clients do not support these methods.        |
| `close()`                                                     | Stop the client's owned services and release its resources.                                                                                                |

### Public exports

The package root exports `connect`, `parseConnectionString`, `parseStreamId`,
`DatabaseCore`, and the declared public types `SSDiskDBClient`, `ConnectOptions`,
`SetOptions`, `DatabaseLimits`, `StreamId`, `MSetEntry`, `BatchOperation`,
`ScanOptions`, `ScanResult`, `KeyPageOptions`, and `KeyPageResult`. `connect()`
returns the client interface; its concrete local and remote client classes are
internal and are not exported from the package root. The Node ESM/CommonJS
package also has a default export object containing `connect`. The JSR/Deno
entrypoint exports the named API; it does not expose the Node default export.
Option interfaces referenced by `ConnectOptions` are accepted structurally as
nested objects even though they are not separately re-exported from the package
root.

`parseConnectionString(uri)` parses the supported local, legacy remote, and gRPC
URI schemes into connection options. `DatabaseCore` is the shared storage core
used by local clients and the gRPC server; most applications should use
`connect()` instead of constructing the core directly.

## TTL / Expiration

TTL (Time-To-Live) controls how long a key is available before SSDiskDB removes
it automatically. TTL is expressed in **milliseconds** and is passed as the
`ttl` option to `db.set()` (and to `hset`, `zset`, `mset`, and `batch`).

```ts
const { connect } = require("@manojgowdain/ssdiskdb");

(async () => {
  const db = await connect();

  // `ttl` is an option to db.set(). It is specified in milliseconds.
  // `5 * 1000` means 5 seconds.
  await db.set("welcome_message", "Hello World!", {
    ttl: 5 * 1000
  });

  console.log(await db.get("welcome_message")); // "Hello World!" (while alive)

  await db.close();
})();
```

### How expiration works

- The absolute expiration timestamp (`Date.now() + ttl`) is stored together with
  the record, so a read can decide from its own primary lookup whether the key
  has expired.
- **TTL is optional.** If `ttl` is not provided, the key follows the normal
  default persistence behavior of SSDiskDB: it stays available until deleted.
- **Reading an expired key** returns `undefined` from `get()`, `false` from
  `exists()`, and `-2` from `ttl()`. The expired record is removed on the read
  path (lazy expiration).
- **Expiration is handled automatically.** A single background worker walks the
  ordered `ttl/<19-digit-expiresAt>/<fullDataKey>` index in bounded batches and
  deletes records whose expiration has passed. It uses no per-key timers, runs
  at a fixed interval, and stops during `close()`. Expired records are also
  removed lazily by reads, so a key is never returned after its TTL expires.
- TTL data survives process restarts: the expiration timestamp and the cleanup
  index are persisted on disk.

### TTL examples

```ts
const { connect } = require("@manojgowdain/ssdiskdb");

(async () => {
  const db = await connect();

  // 5 seconds
  await db.set("temp:5s", "value", { ttl: 5 * 1000 });

  // 1 minute
  await db.set("session", { userId: 123, authenticated: true }, { ttl: 60 * 1000 });

  // 1 hour
  await db.set("token", "abc123", { ttl: 60 * 60 * 1000 });

  // No TTL: persistent until deleted
  await db.set("config", { theme: "dark" });

  console.log(await db.get("session")); // { userId: 123, authenticated: true }

  // After 60 seconds the key has expired:
  console.log(await db.get("session")); // undefined

  await db.close();
})();
```

### Checking a key before and after expiration

```ts
const { connect } = require("@manojgowdain/ssdiskdb");

(async () => {
  const db = await connect();

  await db.set("short", "value", { ttl: 2 * 1000 }); // 2 seconds

  console.log(await db.get("short"));   // "value"
  console.log(await db.exists("short")); // true
  console.log(await db.ttl("short"));    // >= 0 (remaining milliseconds)

  // Wait past the TTL...
  await new Promise((resolve) => setTimeout(resolve, 2500));

  console.log(await db.get("short"));    // undefined
  console.log(await db.exists("short")); // false
  console.log(await db.ttl("short"));    // -2 (absent or expired)

  await db.close();
})();
```

### TTL reference table

| Example       | TTL (milliseconds)     |
| ------------- | ---------------------- |
| 5 seconds     | `5 * 1000`             |
| 1 minute      | `60 * 1000`            |
| 1 hour        | `60 * 60 * 1000`       |
| 1 day         | `24 * 60 * 60 * 1000`  |

### TTL semantics

- `ttl(key) === -2`: key is absent or expired.
- `ttl(key) === -1`: key exists without expiration.
- `ttl(key) >= 0`: remaining TTL in milliseconds.
- `ttl: 0`: immediately expired; the key is not readable.
- Negative or non-finite values throw a `RangeError`.
- Replacing a record without a TTL removes its previous expiration.
- Old records without TTL metadata remain persistent and readable.
- `set`, `hset`, and `zset` accept per-record `{ ttl }`.
- `expire(key, ttlMs)` sets or replaces a key's TTL, whatever its type;
  `persist(key)` removes it. A single Hash field or Sorted Set member gets its
  own TTL through the `hset`/`zset` options; `ttl()` of a hash reports when its
  last field expires.

Configure cleanup on open:

```ts
const db = await connect({
  storagePath: "./data",
  ttl: {
    cleanupInterval: 1_000, // milliseconds between cleanup passes
    cleanupBatchSize: 500, // maximum index rows processed per pass
  },
});
```

## Bulk operations and scans

Bulk APIs reduce round trips and use LevelDB batch writes where applicable:

```ts
const count = await db.mset([
  ["user:1", { name: "Ada" }],
  { key: "user:2", value: { name: "Lin" }, ttl: 60_000 },
]);

const users = await db.mget(["user:1", "user:2", "missing"]);
await db.mdelete(["user:1", "user:2"]);

await db.batch([
  { type: "set", key: "config:theme", value: "dark" },
  { type: "set", key: "temp", value: "short-lived", ttl: 5_000 },
  { type: "delete", key: "old" },
]);
```

`MSetEntry` accepts either `[key, value]` or `{ key, value, ttl? }`. Tuple
entries do not take a TTL; use the object form when needed. A batch operation is
`{ type: "set", key, value, ttl? }` or `{ type: "delete", key }`. If the same
key occurs more than once, the last operation wins. Batches cover String keys
only.

Scan options are:

```ts
interface ScanOptions {
  prefix?: string; // defaults to ""
  limit?: number; // defaults to 100; valid range 1..5000
  cursor?: string | null;
}
```

```ts
const first = await db.scan({ prefix: "user:", limit: 100 });
console.log(first.entries); // [{ key: "user:1", value: ... }, ...]

if (first.cursor) {
  const next = await db.scan({
    prefix: "user:",
    limit: 100,
    cursor: first.cursor,
  });
  console.log(next.entries);
}

for await (const record of db.streamScan({ prefix: "user:", limit: 500 })) {
  await consume(record);
}
```

The cursor is opaque; pass it back unchanged. A `null` cursor means there are no
more pages. Scans use LevelDB ordered iterators and return logical String keys
without the storage type prefix. `scan()` collects only one page; `streamScan()`
fetches pages incrementally. For all recognized storage types, use
`getAllKeysPage({ cursor?, limit?, search?, type?, namespace? })`; it returns
raw storage-prefixed keys and accepts limits from 1 to 500. Supported types are
`string`, `hash`, `zset`, `list`, `set`, `exact-set`, `geospatial`, `stream`,
and `json`. `namespace` accepts `Local`, a remote server ID, or `all`.
`getAllKeys()` instead collects all records in memory.

## gRPC server and client

gRPC is the primary remote application transport. It uses a persistent HTTP/2
channel and Protocol Buffers. A client reuses its channel for unary operations.
Batches are sent as one RPC and validated against the server's configured
operation limit. Stream scan writes records incrementally with stream
backpressure.

### Start a local server

```bash
npx ssdiskdb start --path ./data --port 8971 --grpc-port 8972
```

The CLI starts the dashboard on `8971` and the gRPC server on `8972`. The gRPC
server binds `0.0.0.0`. Add `--tls-key FILE --tls-cert FILE` to serve it over
TLS (and the dashboard over HTTPS); without them it is plaintext, so keep it
behind network controls on anything but a trusted development network.

### Register a server identity and connect

Register an address or chosen server ID in the database that owns the listener.
The CLI prints the generated API key once:

```bash
npx ssdiskdb server add app-server --path ./data
```

Connect using the exact registered ID and key:

```ts
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb+grpc://API_KEY@localhost:8972/app-server");
try {
  await db.set("order:123", { status: "ready" });
  console.log(await db.get("order:123"));
} finally {
  await db.close();
}
```

Equivalent options form:

```ts
const db = await connect({
  grpcTarget: "localhost:8972",
  apiKey: process.env.SSDISKDB_API_KEY!,
  serverId: "app-server",
  requestTimeoutMs: 5_000,
});
```

The client channel uses a 16 MiB message limit and 60-second keepalive by
default. The public `ConnectOptions` exposes the request deadline; it does not
expose client message-size or keepalive overrides. The server accepts
`maxMessageBytes` (default 16 MiB) and `maxBatchOperations` (default 1,000)
through the `grpc`/`startGrpcServer()` options. Exceeding the batch limit
returns gRPC `RESOURCE_EXHAUSTED`. Normal operations are unary RPCs;
`StreamScan` is server-streaming.

### RPC coverage

The versioned service is `ssdiskdb.v1.SSDiskDB`, defined in
[`proto/ssdiskdb.proto`](proto/ssdiskdb.proto). It has typed RPCs:

- Handshake; Get, Set, Delete, Exists, Incr.
- Expire, TTL, Persist.
- MGet, MSet, MDelete, Batch.
- HashGet, HashSet, HashDelete.
- ZGet, ZSet, ZDelete.
- Scan, GetAllKeysPage, StreamScan, GetAllKeys, Stats, Flush.

and a generic `Call` RPC that runs any catalog operation by name, with
arguments and results in a typed JSON encoding that keeps `Buffer` and
`undefined`. The gRPC client therefore supports every catalog method; only
MULTI/EXEC/DISCARD/WATCH/UNWATCH and Pub/Sub are local-only.

The browser dashboard is still an HTTP interface. The legacy `ssdiskdb://`
HTTP/JSON-RPC remote client is retained for existing deployments; new
application clients should use `ssdiskdb+grpc://`.

## Authentication, authorization, and namespaces

Each gRPC request carries metadata:

```text
authorization: Bearer <API_KEY>
x-ssdiskdb-server-id: <SERVER_ID>
```

The server validates the API key against the registered server ID, or, when
the request names no ID (`Local` or none), against the connecting peer's IP
address. Handshake uses the same check. Every remote caller is scoped to its own
namespace: `client:<server ID>:`, or `client:<IP address>:` for an
IP-registered caller. No remote caller reaches the local (root) keyspace; use a
local client or the dashboard for that. Server IDs are IP addresses or 1 to 128
letters, digits, `.`, `_` and `-`; `local` is reserved. Runtime statistics are
process-wide and are not namespace-isolated.

Manage allowed server/client identities with:

```bash
npx ssdiskdb server add app-server --path ./data
npx ssdiskdb server list --path ./data
npx ssdiskdb server remove app-server --path ./data
```

An unregistered identity is denied. Removing a registration revokes access but
does not delete that identity's stored namespace. `flush()` on an authorized
scoped client flushes only that namespace; `flush()` on a local/admin client
clears application data while preserving configuration.

The dashboard also supports an administrator account and `junior`/`senior`
subaccounts. Dashboard role permissions apply to dashboard routes;
API-key/server registration controls remote database access. These are separate
authentication surfaces.

Dashboard passwords are stored as salted scrypt hashes. Hashes written by 0.3
(unsalted SHA-256) still sign in and are replaced with scrypt at that sign-in.
After 5 failed sign-ins for one username from one address within 15 minutes,
further attempts get `429 Too Many Requests` with a `Retry-After` header.

## TLS

### Dashboard HTTPS

`ssdiskdb start --tls-key server-key.pem --tls-cert server-cert.pem` (or
`SSDISKDB_TLS_KEY` and `SSDISKDB_TLS_CERT`) serves the dashboard over HTTPS and
the gRPC listener over TLS, with the same certificate. Over HTTPS the session
cookie carries `Secure`. From code, pass `dashboardTls: { key, cert }` to
`connect()`, or a TLS object to `startDashboard(port, tls)`.

### gRPC TLS

Without TLS, gRPC uses insecure channel credentials.

Server TLS configuration uses `privateKey` and `certChain`; the server also
accepts `rootCert` and `requireClientCertificate` for mutual TLS:

```ts
import { readFileSync } from "node:fs";

const db = await connect({ storagePath: "./data" });
const address = await db.startGrpcServer({
  host: "0.0.0.0",
  port: 8972,
  privateKey: readFileSync("server-key.pem"),
  certChain: readFileSync("server-cert.pem"),
  rootCert: readFileSync("client-ca.pem"),
  requireClientCertificate: true,
});
```

Client TLS configuration uses `grpcTls`:

```ts
import { readFileSync } from "node:fs";

const db = await connect({
  grpcTarget: "db.example.com:8972",
  apiKey: process.env.SSDISKDB_API_KEY!,
  serverId: "app-server",
  grpcTls: {
    rootCert: readFileSync("server-ca.pem"),
    serverName: "db.example.com",
    privateKey: readFileSync("client-key.pem"), // for mTLS
    certChain: readFileSync("client-cert.pem"), // for mTLS
  },
});
```

`GrpcTlsClientOptions` fields are `rootCert`, `privateKey`, `certChain`, and
optional `serverName`. `GrpcServerOptions` fields are `host`, `port`,
`privateKey`, `certChain`, `rootCert`, `requireClientCertificate`,
`maxMessageBytes`, and `maxBatchOperations`. Provide certificates through a
secret manager or protected files; do not commit keys into source control.

### Removed client-side encryption

Client-side value encryption (the `encryptionKey` option and the
`ssdiskdb+encry://` / `ssdiskdb+grpc+encry://` URIs with `?key=`) has been
removed. Passing any of them now throws instead of silently storing plaintext.
Values are stored as written. Protect data at rest with disk or volume
encryption and file permissions on the database folder, and protect data in
transit with gRPC TLS.

Reading a value that an older release encrypted throws
`LegacyEncryptedValueError` rather than returning ciphertext. To migrate such
values, read them with `@manojgowdain/ssdiskdb@0.3.x` and the original key,
then write them again with this release.

## Dashboard

Start the dashboard from code:

```ts
const db = await connect({
  storagePath: "./data",
  startDashboard: true,
  dashboardPort: 8971,
});
```

Or use the CLI:

```bash
npx ssdiskdb start --path ./data --port 8971
```

A new database has no dashboard account; there is no built-in login. Create the
admin account first, either from the CLI (before or while the server runs):

```bash
npx ssdiskdb credentials --username admin --password "use-a-unique-password" --path ./data
```

or by opening the one-time setup link that `ssdiskdb start` prints
(`http://localhost:8971/setup?token=...`). Until an account exists, the
dashboard shows only the setup page and its APIs return `401`. Passwords need at
least 8 characters; usernames may use letters, digits, `.`, `_`, `@` and `-`. `ssdiskdb start` can also
create the account from `SSDISKDB_USERNAME` and `SSDISKDB_PASSWORD` when none
exists yet.

The same command changes the admin account later; existing dashboard sessions
of the old account stop working at once. Dashboard sessions are stored in the
database folder, so they survive a server restart until they expire (24 hours)
or the user logs out.

The dashboard provides a paginated key explorer with search and type/namespace
filters, a JSON-argument Data Operations panel, runtime read/write counters,
server registration, sub-account management, authentication, and role checks.
Add Key covers Strings, Hash fields and Sorted Set members; other data methods
are available through Data Operations. Delete works on every row: a hash or
sorted-set row deletes that one field or member, and any other row deletes the
whole key. The browser communicates with the dashboard HTTP layer; it does not
connect directly to LevelDB. Remote-mode dashboards proxy through the remote
client, and available operations depend on the transport. Dashboard
administration is not the same transport as application gRPC. See the
[Dashboard guide](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DASHBOARD_GUIDE.md) and
[Dashboard feature audit](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DASHBOARD_FEATURE_AUDIT.md).

## CLI reference

The executable is `ssdiskdb` for both the scoped npm package and existing
scripts.

```text
ssdiskdb start [--path PATH] [--port PORT] [--grpc-port PORT] [--cache ENTRIES] [--tls-key FILE --tls-cert FILE]
ssdiskdb start --grpc HOST:PORT --apiKey KEY --serverId ID
ssdiskdb start --remote URL --apiKey KEY --serverId ID
ssdiskdb credentials --username NAME --password PASSWORD [--path PATH]
ssdiskdb server add ADDRESS [API_KEY] [--path PATH]
ssdiskdb server remove ADDRESS [--path PATH]
ssdiskdb server list [--show-keys] [--path PATH]
ssdiskdb subaccount create --username NAME --password PASSWORD [--role junior|senior] [--path PATH]
ssdiskdb subaccount remove USERNAME [--path PATH]
ssdiskdb subaccount list [--path PATH]
ssdiskdb db methods [--json]
ssdiskdb db call METHOD JSON_ARRAY [connection options] [--yes]
ssdiskdb ttl KEY [--path PATH | connection options]
ssdiskdb expire KEY MILLISECONDS [--path PATH | connection options]
ssdiskdb persist KEY [--path PATH | connection options]
```

Connection options are `--remote URL` or `--grpc HOST:PORT` with
`--apiKey KEY --serverId ID`, or a connection URI. Flags can come before or
after the key.

`start` without a remote option opens the local database and launches the
dashboard and gRPC listener. `--uri URI` or a positional
`ssdiskdb://`/`ssdiskdb+grpc://` URI can also select remote mode. Use `--help`
for the installed executable's complete usage text. See the complete
[CLI reference](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/CLI_REFERENCE.md) and
[CLI/dashboard parity matrix](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/CLI_DASHBOARD_PARITY.md).

### Using the CLI while the server runs

Only one process can open a LevelDB folder. While `ssdiskdb start` is running
for a folder, the CLI still works on that folder:

- `credentials`, `server` and `subaccount` commands read and write the folder's
  SQLite configuration file directly, and the running dashboard sees the change
  on its next request.
- `db call`, `ttl`, `expire` and `persist` are forwarded to the running server
  over a loopback-only channel protected by a per-process token.

So the CLI, the dashboard and remote clients can all be used at the same time. A
second `ssdiskdb start` on the same folder exits with "already running".

## Storage format and compatibility

LevelDB remains the storage engine, and the server process is the only owner of
its database. 0.4 rewrites two kinds of 0.3 keys once when it opens a folder;
see [Upgrading to 0.4](#upgrading-to-04). Existing legacy JSON records without
TTL metadata are treated as persistent records. New
record envelopes carry a version/flags byte, optional expiration timestamp, and
encoded payload. TTL index rows are ordered by timestamp and updated with their
records in LevelDB batches.

Storage keys are:

```text
s:<string-key>
h:<escaped hash-name>:<field>
z:<escaped sorted-set-name>:<member>
l:<list-key>   st:<set-key>   pf:<exact-set-key>
geo:<geo-key>  x:<stream-key> json:<json-key>
```

In hash and sorted-set keys, `%` and `:` in the name are written as `%25` and
`%3A`, so the name ends at the first `:`. Remote clients' key names start with
`client:<server ID>:`, with `%` and `:` in the ID encoded the same way (so an
IPv6 address cannot run into the key). The TTL index
uses `ttl/<19-digit-absolute-expiration>/<full-data-key>`. This index supports
bounded background cleanup without loading all expiring keys into memory.

Values are JSON serialized by default; Node `Buffer` values are stored as
binary. Legacy unframed JSON values remain readable.

Accounts, sub-accounts, allowed servers and dashboard sessions are not stored in
LevelDB. They live in `ssdiskdb-config.sqlite` inside the same database folder
(SQLite in WAL mode, file mode `600` on POSIX). `flush()` clears data and keeps
this configuration. Back up the whole folder to keep both.

## Performance, cache, and metrics

### Cache

Caching is disabled by default. Enable it explicitly (policy `lru` or `lfu`, bounded by entries and optionally bytes; see [the cache docs](https://ssdiskdb.js.org/features/in-memory-cache/) for `maxBytes`, `negativeTtl`, `admission`, warm-up and statistics):

```ts
const db = await connect({
  cache: {
    enabled: true,
    maxEntries: 10_000,
    policy: "lru",
    ttl: 30_000, // optional maximum cache residence in ms; 0 means no extra cache TTL
  },
});
```

`maxEntries` defaults to 10,000 when enabled and is clamped to at least one. The
cache stores decoded-record payload bytes, refreshes recency or frequency on hits,
respects record expiration, and is invalidated by writes, deletes, TTL changes,
flushes, and namespace flushes. It is a performance aid only; it is bounded and
correctness does not depend on it. Measure the workload before enabling it.

A server started with the CLI enables the cache with `--cache ENTRIES` or the
`SSDISKDB_CACHE_ENTRIES` environment variable (for Docker):

```bash
npx ssdiskdb start --path ./data --cache 10000
```

The dashboard's Overview shows the cache hit rate.

### Batching and scans

Use `mset`, `mdelete`, or `batch` to apply multiple updates through one LevelDB
batch. Use `mget` for multiple values. Use prefix `scan` or `streamScan` for
String records and `getAllKeysPage()` for bounded all-type inspection rather
than `getAllKeys()` on large datasets. gRPC batch requests are one RPC and are
bounded by `maxBatchOperations`.

### Runtime statistics

`await db.stats()` returns an object with these fields:

| Field                                     | Meaning                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `reads`, `writes`, `deletes`              | Counted database operations.                                                                          |
| `expiredKeys`                             | Records lazily or asynchronously removed after expiration.                                            |
| `cacheHits`, `cacheMisses`                | Cache lookup results.                                                                                 |
| `operationsPerSecond`                     | Current runtime's recent per-second operation counter.                                                |
| `activeConnections`                       | Active connection count when supplied by the caller (the local core snapshot currently reports zero). |
| `bytesRead`, `bytesWritten`               | Counted payload bytes.                                                                                |
| `ttlCleanupRuns`, `ttlCleanupKeysDeleted` | TTL background cleanup activity.                                                                      |

Metrics are in-memory counters for the process lifetime; they are not persisted.
`stats()` is a lightweight snapshot, not a database-wide recount.

### Benchmarks and performance claims

The [`benchmark/`](benchmark/) scripts measure local API and gRPC
workloads and report latency percentiles, throughput, CPU time, and RSS deltas.
[`benchmark/results.md`](benchmark/results.md) records measured baseline and
post-change values. The recorded baseline comparison shows lower local SET/GET
throughput after the record-envelope and TTL changes; SSDiskDB does not claim a
general speedup. Benchmark numbers vary with hardware, OS, filesystem, payload,
concurrency, and LevelDB state.

## Deno and JSR

The package is published at [JSR](https://jsr.io/@manojgowdain/ssdiskdb). CI
type-checks the source entrypoint with `deno check --node-modules-dir=none mod.ts`
and runs `deno publish --dry-run`.

**Local Deno persistence has a known platform limitation:** on Windows with Deno
2.4.5, LevelDB's `classic-level` native addon did not load because no compatible
Node ABI build was available. The local database integration test therefore
could not run under Deno in that environment. Use Node.js for local LevelDB
ownership. This repository has not verified Deno gRPC client runtime behavior
across platforms; test against your chosen Deno version and OS before relying on
it.

The Deno smoke test imports the public source and parses a gRPC URI. It uses
`--allow-env` because the imported gRPC dependency reads logging environment
variables:

```bash
deno check jsr:@manojgowdain/ssdiskdb@0.5.1
deno test --allow-env tests/deno_test.ts
```

## Architecture

```text
Application
      │
      ├──────── Local API ───────────────┐
      │                                  │
      └──────── gRPC / HTTP2 ──┐         │
                               ▼         ▼
                         Database Core
                               │
                  ┌────────────┼────────────┐
                  │            │            │
                Cache      TTL Engine   Batch Engine
                  │            │            │
                  └────────────┼────────────┘
                               │
                          Record Codec
                               │
                             LevelDB
                               │
                              SSD
```

Local clients and the gRPC server use the same database core. Remote clients
reuse an HTTP/2 channel. The dashboard uses the server-side HTTP layer. LevelDB
is not exposed directly to browsers or remote application processes.

## Migration and compatibility

### Upgrading to 0.4

Back up the database folder before the first start with 0.4. On first open, 0.4:

- **Re-encodes remote namespaces.** Keys written by remote clients whose server ID
  contains `:` or `%` (IPv6 addresses, for example) move to the encoded
  `client:<id>:` prefix, with their TTLs. Done once; IDs are matched longest first.
- **Re-encodes hash and sorted-set keys.** 0.3 wrote `h:<name>:<field>`, so a name
  containing `:` could not be told apart from a field. Each 0.3 key is split at
  its last `:` (as 0.3 read it) and rewritten with the escaped name. Keys whose
  name contained `:` are listed in `ssdiskdb-migration-field-keys.json` in the
  database folder, so you can check the split. The rewrite runs once: it is
  recorded in the data itself, so it does not run again even if the config file
  is lost.

Behaviour changes:

- A remote caller with no server ID (or `Local`) is identified by IP address and
  scoped to `client:<IP>:`; in 0.3 an IP-registered caller reached the root
  keyspace. Copy any data such callers need into their namespace.
- `del()`/`unlink()` delete a key of any type and return `0` for a missing key
  (0.3: strings only, always `1`); `hdel()`/`zdel()` return `0` for a missing
  field or member.
- `keys()`, `dbsize()`, `randomkey()` and `type()` cover every data type.
- `exists()`, `expire()`/`pexpire()`/`expireat()`, `ttl()`/`pttl()`, `persist()`
  and `rename()`/`renamenx()` act on a key of any type (0.3: strings only).
- `incr`/`decr` and `hincrby` refuse non-integer values and amounts instead of
  treating them as `0`; sorted-set scores must be finite; geo coordinates and bit
  offsets are range-checked. Bad input is a `TypeError` or `RangeError`, and an
  HTTP `400` over the dashboard and HTTP RPC.
- Inside `multi()`, every write is queued (0.3 queued only `set`, `del` and
  `incr`).
- Stream IDs are monotonic and validated; `xread` is exclusive of the given ID.
- `pfmerge` keeps the destination's members.
- `unsubscribe(channel)` removes every listener for the channel.
- `jsondel` on an array element removes it rather than leaving `null`; JSON
  paths are validated.
- RESP `TTL` answers in seconds, like Redis.
- Dashboard usernames are limited to letters, digits, `.`, `_`, `@` and `-`
  for new accounts; existing accounts keep working.

See [CHANGELOG.md](CHANGELOG.md) for the full list.

### Package name

Install the scoped package with `npm install @manojgowdain/ssdiskdb@0.5` or import
it from JSR. The old unscoped npm package `ssdiskdb` remains a separate package;
this project does not rename or deprecate it. Existing local imports can be
migrated by changing the package specifier and keeping the same `connect()` and
database methods.

### Remote transport

Use `ssdiskdb+grpc://` for new remote applications. Existing `ssdiskdb://`
HTTP/JSON-RPC connection URIs remain accepted for compatibility. The
`ssdiskdb+encry://` and `ssdiskdb+grpc+encry://` URIs were removed with
client-side encryption and now throw. URI parsing does not automatically convert
legacy HTTP URIs to gRPC.

### Existing databases

Existing LevelDB paths and data remain readable. Apart from the one-time key
re-encoding described in [Upgrading to 0.4](#upgrading-to-04), no key is
rewritten. Legacy records without TTL continue to have no expiration. The record
codec reads old JSON records.

When this release first opens a folder, it moves settings that older releases
kept in LevelDB (`config:*` keys: admin account, sub-accounts, allowed servers)
into `ssdiskdb-config.sqlite` and deletes the old keys. This happens once.

**If you signed in with the old built-in `manoj` / `manoj` login**, that
account no longer exists. Create an admin account with `ssdiskdb credentials` or
the setup link before using the dashboard. Accounts you had already set with
`ssdiskdb credentials` are kept.

Values encrypted with the removed `encryptionKey` option cannot be read by this
release; see [Removed client-side encryption](#removed-client-side-encryption).

## Development and benchmarks

```bash
npm install
npm test
npm run typecheck
npm run build
deno check --node-modules-dir=none mod.ts
deno test --allow-env tests/deno_test.ts
deno publish --dry-run --allow-dirty
```

There is no `npm run lint` script in the current package. Deno formatting and
lint checks used for this repository are:

```bash
deno fmt --check deno.json jsr.json mod.ts tests/deno_test.ts
deno lint mod.ts tests/deno_test.ts
```

Run benchmark scripts after building:

```bash
npm run build
node benchmark/local.cjs 2000
node benchmark/grpc.cjs 500
```

`local.cjs` covers String, bulk, TTL, scan, Hash, and Sorted Set calls.
`grpc.cjs` covers unary calls, batch, and scan pages on loopback.
Initialization is excluded from measured request latency; warm-up, sample count,
OS/CPU, memory deltas, and percentiles should be included when comparing runs.
Do not compare measurements from different machines as a controlled before/after
result.

## Documentation

- [Documentation website](https://ssdiskdb.js.org/) — full reference, guides, and examples.
- [Documentation audit](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DOCUMENTATION_AUDIT.md) — implementation checks and validation scope.
- [Documentation feature matrix](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DOCUMENTATION_FEATURE_MATRIX.md) — local and transport feature coverage, semantics, and unsupported capabilities.
- [API reference](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/API_REFERENCE.md) — public method families, pagination, and transport boundaries.
- [Dashboard feature audit](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DASHBOARD_FEATURE_AUDIT.md) — implemented, partial, and missing dashboard capabilities.
- [Dashboard guide](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DASHBOARD_GUIDE.md) — key explorer, Data Operations, roles, and operational limits.
- [CLI reference](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/CLI_REFERENCE.md) — commands, local/remote calls, and destructive-operation confirmation.
- [CLI/dashboard parity](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/CLI_DASHBOARD_PARITY.md) — feature access by interface.
- [End-to-end testing guide](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/END_TO_END_TESTING.md) — automated checks and manual dashboard smoke test.

## Links and license

- [Source and issues](https://github.com/manojgowdain/ssdiskdb)
- [npm package](https://www.npmjs.com/package/@manojgowdain/ssdiskdb)
- [JSR package](https://jsr.io/@manojgowdain/ssdiskdb)
- [Blog post: SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching)
- [Manoj Gowda, developer profile](https://manojgowda.in/)
- [Apache License 2.0](LICENSE)
