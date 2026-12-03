# SSDiskDB

[![CI](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml/badge.svg)](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml)
[GitHub](https://github.com/manojgowdain/ssdiskdb) ·
[npm](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) ·
[JSR](https://jsr.io/@manojgowdain/ssdiskdb) ·
[Manoj Gowda](https://manojgowda.in/)

SSDiskDB is a disk-backed key-value database for Node.js. A local SSDiskDB
process owns a LevelDB database. Applications can use it in-process or connect
to a server over gRPC and HTTP/2 with Protocol Buffers. The library includes
string values, field-based Hash and Sorted Set APIs, persistent TTL, bulk
operations, prefix scans, optional bounded caching, a browser dashboard,
authentication, namespaces, and a CLI.

This guide documents the `@manojgowdain/ssdiskdb@0.3.0` API. For
current platform limitations and validation evidence, see
[Validation report](docs/validation-report.md). No destructive migration is
needed for existing LevelDB databases.

GitHub shows this repository version of the guide. npm and JSR display the
README included in their published package version; their pages will show this
expanded guide after a new package release.

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Connect options](#connect-options)
- [API reference](#api-reference)
- [TTL / Expiration](#ttl--expiration)
- [Bulk operations and scans](#bulk-operations-and-scans)
- [Hash and Sorted Set operations](#hash-and-sorted-set-operations)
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
- [Development and benchmarks](#development-and-benchmarks)

## Install

### Node.js / npm

```bash
npm install @manojgowdain/ssdiskdb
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
deno add jsr:@manojgowdain/ssdiskdb@0.3.0
```

```ts
import { connect } from "jsr:@manojgowdain/ssdiskdb@0.3.0";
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
| `set(key, value, options?)` | Store a JSON-compatible value or Node `Buffer`; optional `{ ttl }`. Resolves to `1`.                                             |
| `get(key)`                  | Return the decoded value, or `undefined` if missing/expired.                                                                     |
| `del(key)`                  | Delete the key and its TTL index; resolves to `1`.                                                                               |
| `exists(key)`               | `true` for a live key, otherwise `false`.                                                                                        |
| `incr(key, amount?)`        | Add `amount` (default `1`) to the numeric value; a missing or non-numeric value starts at `0`. Resolves to the resulting number. |
| `decr(key, amount?)`        | Subtract `amount` (default `1`) from the numeric value. |
| `incrby(key, amount)` / `decrby(key, amount)` | Atomic numeric increment/decrement operations. |
| `setnx(key, value, options?)` | Set a String only when the key is absent. |
| `getset(key, value, options?)` | Replace a String and return the previous value. |
| `append(key, value)` / `strlen(key)` | Append a UTF-8 String or return its byte length. |
| `expire(key, ttlMs)`        | Set or replace a String key's TTL. Returns `false` if it does not exist and `true` if expiration was set.                        |
| `ttl(key)`                  | Remaining milliseconds; `-2` means missing/expired, `-1` means no expiry, and `>= 0` is time remaining.                          |
| `persist(key)`              | Remove expiration from a String key. Returns `false` if missing or already persistent; otherwise `true`.                         |

`del()` returns `1` even if the key did not previously exist. TTL values use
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
values, and transport coverage differ from Redis. See the [parity matrix](docs/REDIS_PARITY_MATRIX.md)
before using these methods in a Redis migration.

| Area | Methods |
|---|---|
| Keys | `type`, `unlink`, `rename`, `renamenx`, `expireat`, `pexpire`, `pttl`, `keys`, `randomkey`, `dbsize`, `flushall` |
| Hashes | `hgetall`, `hmget`, `hmset`, `hexists`, `hlen`, `hkeys`, `hvals`, `hincrby` |
| Lists | `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, `lindex` |
| Sets | `sadd`, `srem`, `smembers`, `sismember`, `scard` |
| Sorted sets | `zrem`, `zrange`, `zrank`, `zscore`, `zcard` |

These are API-level conveniences backed by SSDiskDB's existing storage layout,
not a promise of Redis command conformance. The gRPC transport does not expose
most of these methods. Remote HTTP transactions and Pub/Sub are explicitly
unsupported.

### Advanced data types

The client also provides experimental, partial implementations of:

- `setbit`, `getbit`, `bitcount`, `bitop`, `bitfield`
- `pfadd`, `pfcount`, `pfmerge`
- `geoadd`, `geodist`, `geosearch`
- `xadd`, `xrange`, `xread`
- `jsonset`, `jsonget`, `jsondel`

### RESP subset and Pub/Sub

Start the limited RESP2 command listener alongside local storage. It is not
compatible with the full Redis command set or RESP3. The listener binds to
loopback by default. Non-loopback binds require both a password and TLS key
and certificate:

```ts
const db = await connect({
  storagePath: "./data",
  startRespServer: true,
  resp: { host: "127.0.0.1", port: 6379 }
});
```

The CLI accepts `--resp-host`, `--resp-password`, `--resp-key`, and
`--resp-cert` (or corresponding `SSDISKDB_RESP_*` environment variables).
RESP is disabled in Docker Compose by default. The TCP server is single-process
and does not implement Redis ACLs, database selection beyond database 0,
client tracking, or the complete command semantics.

In-process Pub/Sub is available locally through `publish`, `subscribe`,
`unsubscribe`, `psubscribe`, `punsubscribe`, `pubsubChannels`, and
`pubsubNumsub`. It does not work across remote HTTP or gRPC clients.

`MULTI`/`EXEC`/`WATCH` are currently experimental and do not provide full Redis
transaction guarantees. Do not use them for concurrent or correctness-critical
workloads. Detailed limitations are in [IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md).

### Hash and Sorted Set methods

| Method                                | Behavior                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| `hset(name, field, value, options?)`  | Set a Hash field value; accepts `{ ttl }` for this field record.              |
| `hget(name, field)`                   | Read one Hash field, or `undefined` when absent/expired.                      |
| `hdel(name, field)`                   | Delete one Hash field.                                                        |
| `zset(name, member, score, options?)` | Store a numeric score for a member; accepts `{ ttl }` for this member record. |
| `zget(name, member)`                  | Read the member score, or `undefined` when absent/expired.                    |
| `zdel(name, member)`                  | Delete one Sorted Set member.                                                 |

These are field/member access APIs. The current public API does not include
`hgetall`, `zrange`, score ordering/rank queries, or a score index. `expire()`,
`ttl()`, and `persist()` address String keys; Hash fields and Sorted Set members
can receive TTL through their `hset`/`zset` options but have no separate public
TTL query method.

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
| `startDashboard(port?)`                                       | Start a dashboard HTTP server; defaults to port `8971`.                                                                                                    |
| `startGrpcServer(options?)`                                   | Local client only. Start one gRPC server and return its bound address. Remote clients reject this method.                                                  |
| `setCredentials(username, passwordHash)` / `getCredentials()` | Local management methods for dashboard admin credentials. CLI hashes a new password before storing it. Remote clients do not support these methods.        |
| `close()`                                                     | Stop the client's owned services and release its resources.                                                                                                |

### Public exports

The package root exports `connect`, `parseConnectionString`, `DatabaseCore`, and
the declared public types `SSDiskDBClient`, `ConnectOptions`, `SetOptions`,
`MSetEntry`, `BatchOperation`, `ScanOptions`, `ScanResult`, `KeyPageOptions`,
and `KeyPageResult`. `connect()`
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
- `expire(key, ttlMs)` sets or replaces a String key's TTL; `persist(key)`
  removes it. Hash fields and Sorted Set members receive TTL only through their
  `hset`/`zset` options and have no separate public TTL query method.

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
server defaults to host `0.0.0.0` and insecure transport unless TLS credentials
are configured; protect the listener with TLS and network controls before
exposing it beyond a trusted development network.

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
[`proto/ssdiskdb.proto`](proto/ssdiskdb.proto). RPCs include:

- Handshake; Get, Set, Delete, Exists, Incr.
- Expire, TTL, Persist.
- MGet, MSet, MDelete, Batch.
- HashGet, HashSet, HashDelete.
- ZGet, ZSet, ZDelete.
- Scan, StreamScan, GetAllKeys, Stats, Flush.

The browser dashboard is still an HTTP interface. The legacy `ssdiskdb://`
HTTP/JSON-RPC remote client is retained for existing deployments; new
application clients should use `ssdiskdb+grpc://`.

## Authentication, authorization, and namespaces

Each gRPC request carries metadata:

```text
authorization: Bearer <API_KEY>
x-ssdiskdb-server-id: <SERVER_ID>
```

The server validates the API key against the registered server identity or
connecting peer address before performing an operation. Handshake uses the same
authorization check. A non-`Local` server ID receives a scoped client; current
HTTP RPC data operations and gRPC methods apply that identity to their supported
key families. `Local` is a special registered identity that accesses the
unscoped database. Keep its credentials restricted to trusted administrators.
Runtime statistics are process-wide and are not namespace-isolated.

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

## TLS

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
least 8 characters; usernames cannot contain `:`. `ssdiskdb start` can also
create the account from `SSDISKDB_USERNAME` and `SSDISKDB_PASSWORD` when none
exists yet.

The same command changes the admin account later; existing dashboard sessions
of the old account stop working at once. Dashboard sessions are stored in the
database folder, so they survive a server restart until they expire (24 hours)
or the user logs out.

The dashboard provides a paginated key explorer with search and type/namespace
filters, a JSON-argument Data Operations panel, runtime read/write counters,
server registration, sub-account management, authentication, and role checks.
The existing Add Key and direct Delete forms cover Strings, Hash fields, and
Sorted Set members; other supported data methods are available through Data
Operations. The browser communicates with the dashboard HTTP layer; it does not
connect directly to LevelDB. Remote-mode dashboards proxy through the remote
client, and available operations depend on the transport. Dashboard
administration is not the same transport as application gRPC. See the
[Dashboard guide](docs/DASHBOARD_GUIDE.md) and
[Dashboard feature audit](docs/DASHBOARD_FEATURE_AUDIT.md).

## CLI reference

The executable is `ssdiskdb` for both the scoped npm package and existing
scripts.

```text
ssdiskdb start [--path PATH] [--port PORT] [--grpc-port PORT]
ssdiskdb start --grpc HOST:PORT --apiKey KEY --serverId ID
ssdiskdb start --remote URL --apiKey KEY --serverId ID
ssdiskdb credentials --username NAME --password PASSWORD [--path PATH]
ssdiskdb server add ADDRESS [API_KEY] [--path PATH]
ssdiskdb server remove ADDRESS [--path PATH]
ssdiskdb server list [--path PATH]
ssdiskdb subaccount create --username NAME --password PASSWORD [--role junior|senior] [--path PATH]
ssdiskdb subaccount remove USERNAME [--path PATH]
ssdiskdb subaccount list [--path PATH]
ssdiskdb db methods [--json]
ssdiskdb db call METHOD JSON_ARRAY [connection options] [--yes]
ssdiskdb ttl KEY [--path PATH]
ssdiskdb expire KEY MILLISECONDS [--path PATH]
ssdiskdb persist KEY [--path PATH]
```

`start` without a remote option opens the local database and launches the
dashboard and gRPC listener. `--uri URI` or a positional
`ssdiskdb://`/`ssdiskdb+grpc://` URI can also select remote mode. Use `--help`
for the installed executable's complete usage text. See the complete
[CLI reference](docs/CLI_REFERENCE.md) and
[CLI/dashboard parity matrix](docs/CLI_DASHBOARD_PARITY.md).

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
its database. Existing databases open without destructive migration. Existing
legacy JSON records without TTL metadata are treated as persistent records. New
record envelopes carry a version/flags byte, optional expiration timestamp, and
encoded payload. TTL index rows are ordered by timestamp and updated with their
records in LevelDB batches.

Logical data prefixes are preserved:

```text
s:<string-key>
h:<hash-name>:<field>
z:<sorted-set-name>:<member>
```

Remote non-`Local` clients use the `client:<serverId>:` namespace. The TTL index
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

Caching is disabled by default. Enable a bounded LRU cache explicitly:

```ts
const db = await connect({
  cache: {
    enabled: true,
    maxEntries: 10_000,
    ttl: 30_000, // optional maximum cache residence in ms; 0 means no extra cache TTL
  },
});
```

`maxEntries` defaults to 10,000 when enabled and is clamped to at least one. The
cache stores decoded-record payload bytes, refreshes LRU recency on hits,
respects record expiration, and is invalidated by writes, deletes, TTL changes,
flushes, and namespace flushes. It is a performance aid only; it is bounded and
correctness does not depend on it. Measure the workload before enabling it.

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

The package is published at [JSR](https://jsr.io/@manojgowdain/ssdiskdb). The
source entrypoint passes `deno check`, and the published
`jsr:@manojgowdain/ssdiskdb@0.3.0` entrypoint also passed a Deno type check in
the validation environment.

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
deno check jsr:@manojgowdain/ssdiskdb@0.3.0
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

### Package name

Install the scoped package with `npm install @manojgowdain/ssdiskdb` or import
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

Existing LevelDB paths and data remain readable; no destructive key rewrite is
performed. Legacy records without TTL continue to have no expiration. The new
record codec reads old JSON records.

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
deno check mod.ts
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
- [AI Agent Documentation](https://ssdiskdb.js.org/aiagents) — self-contained reference for code-generation agents.
- [Documentation audit](docs/DOCUMENTATION_AUDIT.md) — implementation checks and validation scope.
- [Documentation feature matrix](docs/DOCUMENTATION_FEATURE_MATRIX.md) — local and transport feature coverage, semantics, and unsupported capabilities.
- [API reference](docs/API_REFERENCE.md) — public method families, pagination, and transport boundaries.
- [Dashboard feature audit](docs/DASHBOARD_FEATURE_AUDIT.md) — implemented, partial, and missing dashboard capabilities.
- [Dashboard guide](docs/DASHBOARD_GUIDE.md) — key explorer, Data Operations, roles, and operational limits.
- [CLI reference](docs/CLI_REFERENCE.md) — commands, local/remote calls, and destructive-operation confirmation.
- [CLI/dashboard parity](docs/CLI_DASHBOARD_PARITY.md) — feature access by interface.
- [End-to-end testing guide](docs/END_TO_END_TESTING.md) — automated checks and manual dashboard smoke test.

## Links and license

- [Source and issues](https://github.com/manojgowdain/ssdiskdb)
- [npm package](https://www.npmjs.com/package/@manojgowdain/ssdiskdb)
- [JSR package](https://jsr.io/@manojgowdain/ssdiskdb)
- [Author website](https://manojgowda.in/)
- [Apache License 2.0](LICENSE)
