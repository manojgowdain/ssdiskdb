---
title: "SSDiskDB reference"
description: "The complete SSDiskDB reference: install, connect options, configuration, the client API by data type, TTL, HTTP and gRPC, security, CLI, dashboard and deployment."
keywords: ["SSDiskDB reference","SSDiskDB API","SSDiskDB configuration","SSDiskDB CLI"]
slug: /reference/
sidebar_position: 1
---

Everything from installation to deployment on one page. Each topic also has its own page in the sidebar.

## Install and run {#installation}

| Method | Command | What you get |
| --- | --- | --- |
| npm | `npm install @manojgowdain/ssdiskdb` | The library and the `ssdiskdb` CLI in your project. |
| Installer script (Linux, macOS) | [`install.sh`, one command](#linux-and-macos) | Node.js if it is missing, and a global `ssdiskdb` command. |
| Docker Compose | [`docker compose up -d --build`](#docker-compose) in a clone | The server and dashboard in a container built from source. |
| Docker installer script (Linux, macOS) | [`docker-install.sh`, one command](#docker-installer-script) | Docker if it is missing, then the Docker Compose setup. |
| Deno / JSR | `deno add jsr:@manojgowdain/ssdiskdb@0.4.1` | The library for Deno; see the [runtime notes](#sdk-support). |

### Node.js application

```bash
npm install @manojgowdain/ssdiskdb
npx ssdiskdb --help
npx ssdiskdb start --path ./data/ssdiskdb
```

This reference covers version `0.4.1`. The package includes ESM/CommonJS entrypoints plus TypeScript declarations. It does not declare an npm `engines` minimum; CI tests Node.js 20.19 and 22, and the Docker image uses Node.js 20. Upgrading from 0.3? Read [Upgrading to 0.4](#upgrading) first.

### Linux and macOS

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | bash
ssdiskdb start
```

The [installer script](pathname:///install.sh) installs Node.js 20 if it is missing (with apt-get, dnf, yum or Homebrew), then installs the package globally with `sudo npm install -g @manojgowdain/ssdiskdb`. It never touches an existing database folder, so it is safe to run again to upgrade. It runs `sudo`, so read it before piping it to `bash`. If Node.js is already installed, `npm install -g @manojgowdain/ssdiskdb` does the same.

After `ssdiskdb start`, open `http://localhost:8971` and create the admin account with the setup link it prints, or run `ssdiskdb credentials --username <name> --password <password>`.

### Windows

Use a supported Node.js installation and npm, or Docker Desktop with Compose. The shell installer is not for Windows. The local database uses a native LevelDB binding; see [runtime notes](#sdk-support) for Deno limitations.

### Docker Compose

```bash
git clone https://github.com/manojgowdain/ssdiskdb.git
cd ssdiskdb
docker compose up -d --build
```

Compose publishes the dashboard on `8971` and persists data in `./ssdb-local-db`. RESP is disabled and not published by the default Compose configuration. The image is built from this repository; the generic Node base image is pulled from its registry.

Open `http://localhost:8971` after the container is healthy. There is no built-in login: set `SSDISKDB_USERNAME` and `SSDISKDB_PASSWORD` in the Compose environment (commented out in `docker-compose.yml`), or open the one-time setup link from `docker compose logs`.

### Docker installer script

```bash
curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash
```

The [Docker installer script](pathname:///docker-install.sh) installs Docker and the Compose plugin if they are missing (apt-get, dnf or Homebrew), clones the repository into `~/ssdiskdb` (or `$SSDISKDB_HOME`), builds the image locally, starts it, and waits for the dashboard's health check. Running it again updates that checkout to the latest `main`, discarding local changes in the folder, and keeps the database in `ssdb-local-db`.

## Connect options and transports {#connection-options}

The public factory is `connect(pathOrOptions?, options?)`. Common options are:

| Option | Purpose | Default / notes |
| --- | --- | --- |
| `storagePath` | Local LevelDB directory | `./ssdb-local-db` |
| `encryptionKey` | Removed client-side value encryption | Throws if passed; use disk encryption and TLS |
| `ttl` | Expiration cleanup settings | Worker defaults: 1000 ms interval, batch size 500; see [TTL](#ttl) |
| `cache` | Bounded in-process LRU cache | Disabled unless configured |
| `startDashboard`, `dashboardPort`, `dashboardTls` | Start the dashboard over HTTP or HTTPS | Dashboard port defaults to 8971 |
| `remoteUrl`, `apiKey`, `serverId` | Connect using the SSDiskDB HTTP RPC | API key and registered server ID required |
| `grpcTarget`, `grpcTls`, `requestTimeoutMs` | Connect using gRPC | Timeout defaults to 5000 ms; TLS is optional in code |
| `startGrpcServer`, `grpc` | Start a gRPC listener for a local database | Off unless requested via connect options; CLI \`start\` does start one |
| `startRespServer`, `resp` | Start the limited RESP2 listener | Off unless requested; default bind is loopback |
| `limits` | Request limits | `{ maxBitOffset: 2 ** 26 }`; larger bit offsets are refused |

The accepted connection URI schemes are `ssdiskdb://` and `ssdiskdb+grpc://`; the former `+encry` forms now throw because client-side encryption was removed. They can be passed as the first string or in `storagePath`. The legacy HTTP URI forms build an HTTP URL; use `remoteUrl: "https://..."` when TLS is required. Although `username` and `password` appear in the TypeScript options type, `connect()` does not consume them; use the `ssdiskdb credentials` CLI command to update dashboard credentials.

### Remote HTTP RPC

```js
const db = await connect({
  remoteUrl: "https://db.example.com",
  apiKey: process.env.SSDISKDB_API_KEY,
  serverId: "app-server"
});
```

The explicit `remoteUrl` can use HTTPS if the server is configured for it. The legacy `ssdiskdb://` URI parser constructs an HTTP URL; do not assume that URI form negotiates HTTPS.

### gRPC client

```js
import { readFileSync } from "node:fs";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  grpcTarget: "db.example.com:8972",
  apiKey: process.env.SSDISKDB_API_KEY,
  serverId: "app-server",
  grpcTls: { rootCert: readFileSync("./certs/ca.pem") }
});
```

gRPC reuses a channel. Besides its typed RPCs, a generic `Call` RPC runs any catalog operation by name, so every method except transactions and Pub/Sub works over gRPC.

## Configuration reference {#configuration}

These are the environment variables read by the CLI. The Docker entrypoint uses the CLI defaults, so `SSDISKDB_PORT` and `SSDISKDB_DATA_DIR` also configure the container listener and data directory. There are no `SSDISKDB_PROTOCOL` or `SSDISKDB_TLS_ENABLED` variables.

| Variable | Read by | Meaning |
| --- | --- | --- |
| `SSDISKDB_PORT` | CLI / Docker | Dashboard HTTP port; default 8971. |
| `SSDISKDB_DATA_DIR` | CLI / Docker | Local LevelDB directory; CLI default is `./ssdb-local-db`. |
| `SSDISKDB_USERNAME` | CLI | Admin username used by `start` to create the admin account when none exists yet. |
| `SSDISKDB_PASSWORD` | CLI | Admin password for that first account (at least 8 characters). An existing account is never overwritten. |
| `SSDISKDB_TLS_KEY`, `SSDISKDB_TLS_CERT` | CLI | PEM key and certificate paths; serve the dashboard over HTTPS and gRPC over TLS. Both are required together. |
| `SSDISKDB_RESP_PORT` | CLI | Enables the RESP listener when set. |
| `SSDISKDB_RESP_HOST` | CLI | RESP bind address; defaults to `127.0.0.1`. |
| `SSDISKDB_RESP_PASSWORD` | CLI | RESP AUTH password. |
| `SSDISKDB_RESP_KEY`, `SSDISKDB_RESP_CERT` | CLI | RESP TLS PEM key and certificate paths; both are required together. |
| `SSDISKDB_RESP_CA` | CLI | Client CA path; enables client-certificate requests for mutual TLS. |

`SSDISKDB_TLS_KEY`/`SSDISKDB_TLS_CERT` (or `--tls-key`/`--tls-cert`) give the CLI's dashboard and gRPC listeners one certificate; for separate certificates or mutual TLS, use the TypeScript option objects. Keep credentials and private keys in a secret manager or protected files; do not put real secrets in documentation, source, or shell history.

## Client API overview {#methods}

The local TypeScript/JavaScript client is the broadest API surface. This list reflects methods in the public `SSDiskDBClient` interface; Redis-like names do not guarantee Redis semantics.

| Area | Methods | Notes |
| --- | --- | --- |
| Strings / keys | `set`, `get`, `setnx`, `getset`, `append`, `strlen`, `del`, `unlink`, `exists`, `type`, `rename`, `renamenx`, `keys`, `randomkey`, `dbsize`, `flushall` | Key commands (`del`, `unlink`, `exists`, `type`, `rename`, `renamenx`, `keys`, `randomkey`, `dbsize`, and the expiry methods) cover every data type. |
| Numbers | `incr`, `decr`, `incrby`, `decrby` | Integer counters; non-integer values and amounts are refused. |
| Bulk / scans | `mget`, `mset`, `msetnx`, `mdelete`, `batch`, `scan`, `streamScan`, `getAllKeysPage` | Bulk mutation/batch covers String records. Scan is String-prefix pagination; all-type listing has a separate bounded page API. |
| Hashes | `hset`, `hget`, `hdel`, `hgetall`, `hmget`, `hmset`, `hexists`, `hlen`, `hkeys`, `hvals`, `hincrby` | Stored as one record per field; names may contain `:`. `expire` applies to every field; `hset`'s `ttl` option to one. |
| Lists | `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, `lindex` | Whole-list serialized value; no blocking commands. |
| Sets | `sadd`, `srem`, `smembers`, `sismember`, `scard` | Whole-set serialized value; no set algebra or scan. |
| Sorted sets | `zset`, `zget`, `zdel`, `zrem`, `zrange`, `zrank`, `zscore`, `zcard` | Basic member/score operations; not a complete Redis ZSET command set. |
| Lifecycle / diagnostics | `stats`, `close`, `startDashboard`, `startGrpcServer`, `startRespServer`, `getAllKeys`, `getAllKeysPage`, `flush`, `setCredentials`, `getCredentials` | `getAllKeysPage` is bounded; `getAllKeys` materializes every record. Server startup and credential helpers are local-only. |

### Methods by transport

“HTTP RPC” below means the authenticated SSDiskDB-specific `/api/rpc` endpoint, not dashboard CRUD or generic REST. Transport names indicate whether a client/server method exists; they do not imply Redis wire semantics or identical namespaces.

| Method group | Local client | HTTP RPC client | gRPC | RESP2 |
| --- | --- | --- | --- | --- |
| String/key basics and expiration | Available | Available | Available | Subset; see command list below |
| Bulk and scans | mget/mset/msetnx/mdelete/batch/scan/streamScan/getAllKeysPage | Available | Available | MGET and MSET; no SCAN |
| Hashes and sorted sets | Available | Available | Available | Partial hash and sorted-set commands |
| Lists and sets | Available | Available | Available | Partial list and set commands |
| Bitmap, exact-set, geospatial, stream, JSON helpers | Available with limits below | Available | Available | Not implemented |
| Transactions / WATCH | Limited and non-atomic | Explicitly rejected | Explicitly rejected | Not implemented |
| Pub/Sub | In-process only | Explicitly rejected | Explicitly rejected | PUBLISH only; SUBSCRIBE answers an error |
| Stats / flush / key listing | Available | stats, scoped flush, paginated listing | stats, scoped flush, paginated listing | DBSIZE and FLUSHDB/FLUSHALL |

gRPC runs the catalog through typed RPCs plus a generic `Call` RPC; HTTP RPC runs the same catalog. Both scope every call to the caller's namespace. API-key registration is still the authorization boundary, and runtime statistics remain process-wide.

## Strings and key management {#strings}

Values are JSON-serialized by default; Node.js `Buffer`s are stored as bytes. Missing values read as `undefined`. Operations are asynchronous.

```js
await db.set("session:42", { userId: 42 }, { ttl: 30_000 });
const value = await db.get("session:42");
const hasKey = await db.exists("session:42");
const remainingMs = await db.pttl("session:42");

await db.setnx("lock", "owner");
await db.getset("status", "ready");
await db.append("log", " started");
const bytes = await db.strlen("log");
```

| Methods | Result / behavior | Important difference |
| --- | --- | --- |
| `set(key, value, options?)` | Stores and resolves to 1. Options: `ttl`, `nx`, `xx`, `keepTtl`, `get`. | TTL is milliseconds. `nx`/`xx` resolve to 0 when they skip the write; `get` resolves to the previous value. |
| `get(key)` | Decoded value or `undefined`. | Values are not Redis wire-format strings. |
| `del(key)`, `unlink(key)` | Delete a key of any type; resolve to 1 if it existed, otherwise 0. | A hash or sorted set is deleted with all its fields or members. `{ type }` deletes only that type of a name. |
| `setnx`, `getset` | `setnx` returns 1 when set, otherwise 0; `getset` returns the previous value. | Missing previous value is `undefined`; options and Redis return semantics are limited. |
| `append`, `strlen` | String append / UTF-8 byte length. | Require String values. |
| `expire`, `expireat`, `pexpire`, `ttl`, `pttl`, `persist` | Expiration and remaining time in milliseconds. | Any type; on a hash or sorted set they act on every field or member, and `ttl` reports when the last one expires. |
| `keys`, `randomkey`, `dbsize` | Pattern list, sampled key, and count. | Every data type; a hash counts as one key. Remote servers' namespaces are left out locally; a remote client sees its own namespace. |
| `rename`, `renamenx`, `type`, `flushall` | Key-management helpers. | `type` reports `string`, `hash`, `zset`, `list`, `set`, `pf`, `geo`, `stream`, `json` or `none`; `rename` moves a key of any type with its expiry and replaces whatever the destination held. |

### Bulk, batch, and scanning

`mget(keys)`, `mset(entries)`, `msetnx(entries)`, `mdelete(keys)`, and `batch(operations)` operate on String records. Batch supports `{ type: "set", key, value, ttl? }` and `{ type: "delete", key }`. `scan({ prefix, limit, cursor })` returns `{ entries, cursor }`; `streamScan()` yields pages. These are SSDiskDB scan semantics, not fully Redis-compatible SCAN cursor behavior.

```js
const page = await db.scan({ prefix: "user:", limit: 100 });
for (const { key, value } of page.entries) console.log(key, value);

for await (const entry of db.streamScan({ prefix: "user:", limit: 500 })) {
  console.log(entry.key, entry.value);
}
```

`getAllKeysPage({ cursor?, limit?, search?, type?, namespace? })` is the separate all-type explorer. It supports page sizes from 1 to 500 and returns `{ entries, cursor }`; reuse the opaque cursor for the next page. Supported types are String, Hash, Sorted Set, List, Set, exact-member set, geospatial, stream, and JSON. Bitmap data shares String storage. Prefer this method over unpaged `getAllKeys()` for interactive inspection.

## Hashes, lists, sets, and sorted sets {#collections}

These APIs are available on the local client. Collections have a partial command surface and are not backed by a unified Redis typed-key model. Lists and sets are serialized as whole values; large collection mutations can rewrite the full value.

### Hashes

```js
await db.hmset("user:42", { name: "Ada", city: "London" });
const name = await db.hget("user:42", "name");
const user = await db.hgetall("user:42");
const fields = await db.hmget("user:42", ["name", "city"]);
await db.hincrby("visits", "count", 1);
await db.hdel("user:42", "city");
```

Available: `hset`, `hget`, `hdel`, `hgetall`, `hmget`, `hmset`, `hexists`, `hlen`, `hkeys`, `hvals`, `hincrby`. Hash names may contain `:`; `hset("a:b", "c", 1)` and `hset("a", "b:c", 1)` are different records. Hash fields may receive the API's millisecond `{ ttl }` option; there is no whole-hash expiry. `hincrby` needs integer values and amounts.

### Lists and sets

```js
await db.rpush("jobs", ["one", "two"]);
await db.lpush("jobs", ["urgent"]);
const first = await db.lpop("jobs");
const items = await db.lrange("jobs", 0, -1);

await db.sadd("roles", ["reader", "writer"]);
const roles = await db.smembers("roles");
const isWriter = await db.sismember("roles", "writer");
```

Lists: `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, `lindex`. Sets: `sadd`, `srem`, `smembers`, `sismember`, `scard`. Blocking queues, list trimming, set algebra, and collection scans are not implemented.

### Sorted sets

```js
await db.zset("scores", "ada", 42);
await db.zset("scores", "lin", 38);
const members = await db.zrange("scores", 0, -1);
const score = await db.zscore("scores", "ada");
const rank = await db.zrank("scores", "ada");
```

Available: `zset`, `zget`, `zdel`, `zrem`, `zrange`, `zrank`, `zscore`, `zcard`. Scores must be finite numbers. Score-bound, lexicographic, weighted, and other Redis sorted-set commands are not provided.

### Return values and missing data

| Group | Representative returns | Missing / no-op behavior |
| --- | --- | --- |
| Hashes | `hset`: 1; `hdel`: 1 if the field existed, otherwise 0; `hmset`: fields written; `hgetall`: object; `hmget`: values in input order; `hincrby`: new integer. | `hget` yields `undefined`; `hgetall` yields `{}`; `hmget` uses `undefined` for missing fields. |
| Lists | Push methods return resulting length; range returns an array; length returns a number. | Pop/index methods yield `undefined`; range yields `[]`; length yields 0. |
| Sets | `sadd`/`srem` return added/removed counts; membership returns boolean. | Members return `[]`; cardinality returns 0. |
| Sorted sets | `zset` returns 1; `zdel` and `zrem` return 1 if the member existed, otherwise 0; range returns ordered member names. | `zget`, `zscore`, and `zrank` yield `undefined`; cardinality is 0. |

These are SSDiskDB method results, not Redis command return guarantees. Type and input validation errors reject the promise: wrong collection types, non-integer counters, non-finite scores and malformed stream IDs or JSON paths throw `TypeError`; out-of-range bit offsets, coordinates and TTL values throw `RangeError`. Over the dashboard and HTTP RPC both are HTTP 400.

## Advanced and experimental structures {#advanced-types}

These methods are limited SSDiskDB APIs, not Redis module compatibility. Validate data size and semantics before use.

| API family | Methods | Status and limits |
| --- | --- | --- |
| Bitmap | `setbit`, `getbit`, `bitcount`, `bitop` | Partial Basic bit operations; BITOP AND uses the shortest input length. Offsets must be below `limits.maxBitOffset` (default 2^26). |
| Bitfield | `bitfield` | Experimental Operates on individual bits; no Redis integer widths, signedness, overflow, or offset model. |
| HyperLogLog-like | `pfadd`, `pfcount`, `pfmerge` | Experimental Stores exact serialized members, not a probabilistic/compact HLL; memory grows with cardinality. `pfmerge` keeps the destination's members. |
| Geospatial | `geoadd`, `geodist`, `geosearch` | Partial Basic coordinate storage and Haversine distance/radius search; longitude ±180 and latitude ±85.05112878; no Redis GEO index/command parity. |
| Streams | `xadd`, `xrange`, `xread` | Partial Validated, monotonic `<ms>-<seq>` IDs; append/range/read only; no consumer groups, acknowledgements, pending lists, blocking reads, or trimming. |
| JSON documents | `jsonset`, `jsonget`, `jsondel` | Partial Whole-document persistence and `$.a.b` dot paths over own properties (`__proto__`, `constructor`, `prototype` refused); not RedisJSON path syntax or multi-match semantics. |
| Bloom, Cuckoo, Count-Min Sketch, Top-K | None | Not supported |
| Time series, vector search | None | Not supported |
| Queues / jobs | No job API | Not supported Lists do not provide retries, delays, dead-lettering, or worker management. |
| Distributed locks | None | Not supported Per-key locks are internal and process-local. |

### Example calls

```js
const previousBit = await db.setbit("flags", 5, 1);
const isSet = await db.getbit("flags", 5);

await db.pfadd("visitors", ["user-1", "user-2"]);
const exactCount = await db.pfcount(["visitors"]);

await db.geoadd("places", [
  { longitude: -0.1276, latitude: 51.5072, member: "London" }
]);
const nearby = await db.geosearch("places", -0.12, 51.50, 5, "km");

const streamId = await db.xadd("events", { kind: "created" });
const rows = await db.xrange("events", "-", "+", 100);
const moreRows = await db.xread({ events: "0" }, 100);

await db.jsonset("profile", { name: "Ada" });
const profileName = await db.jsonget("profile", "$.name");
await db.jsondel("profile", "$.name");
```

Examples above: `setbit` returns the previous bit; `getbit` returns 0 or 1. `pfadd` returns 1 if it added any member, otherwise 0; `pfcount` returns exact unique-member cardinality. `geoadd` returns new-member count; `geosearch` returns member names. `xadd` returns an ID; `xrange`/`xread` return entry objects with `id` and `fields`. `xread` returns the entries after the supplied ID (so `"0"` reads from the beginning, and `"$"` returns none of the existing entries); `xrange` bounds are inclusive unless prefixed with `(`. An explicit `xadd` ID must be greater than the stream's last ID. `jsonset` returns `true`; `jsonget` returns the selected value or `undefined`, and `jsondel` returns a count (deleting an array element removes it). `bitfield` accepts `{ operation: "GET" | "SET" | "INCRBY", offset, value? }` but each operation targets one bit. GET and SET return the previous bit; INCRBY returns its arithmetic result but stores only the resulting bit value (0 or 1), not an integer field. Stream entries and JSON documents are persisted as serialized values; repeated updates can rewrite the full structure.

## TTL and expiration {#ttl}

Public TTL values are milliseconds. TTL metadata and an ordered cleanup index are persisted; reads also avoid returning expired String records. A bounded cleanup worker removes expired records in batches.

```js
await db.set("temporary", "value", { ttl: 5_000 });
console.log(await db.ttl("temporary")); // Remaining milliseconds
await db.persist("temporary");          // Remove expiration
```

| Method / value | Meaning |
| --- | --- |
| `ttl(key)` / `pttl(key)` | Remaining time in milliseconds. |
| `-2` | Absent or expired. |
| `-1` | Present without expiration. |
| `expire(key, ttlMs)`, `pexpire` | Set relative expiration in milliseconds. |
| `expireat(key, timestampMs)` | Set absolute Unix time in milliseconds. |
| `persist(key)` | Remove the key's expiration when present. |

`expire`, `ttl` and `persist` act on a key of any type; on a hash or sorted set they set or clear the expiry of every field or member, and `ttl` reports when the last one expires. The `ttl` option of `hset`/`zset` expires a single field or member. Negative or non-finite TTL input is rejected.

## Transactions, atomicity, and Pub/Sub {#transactions}

:::warning

**Do not use as a Redis transaction guarantee.** Between `multi()` and `exec()`, every write method on the local client resolves to `"QUEUED"`; `exec()` then runs the queue sequentially, not as one atomic LevelDB batch. Reads run at once and do not see queued writes. Its transaction state is shared on the client instance, and calls from transports (dashboard, HTTP RPC, gRPC, RESP) are never queued.

:::

`batch()` does use a LevelDB batch for its supported String set/delete operations. Per-key promise locks are process-local. Neither mechanism provides multi-process transactions, distributed locking, or Redis WATCH conflict semantics.

Pub/Sub methods (`publish`, `subscribe`, `unsubscribe`, `psubscribe`, `punsubscribe`, `pubsubChannels`, `pubsubNumsub`) use an in-process broker. They do not deliver across processes or remote HTTP/gRPC clients. The remote HTTP client rejects Pub/Sub and transaction methods explicitly.

```js
const subscription = await db.subscribe("updates", message => {
  console.log(message);
});
await db.publish("updates", "local process only");
await subscription.unsubscribe();
```

A subscription handle removes only its own listener. `unsubscribe(channel)` removes every listener the client added to the channel and resolves to how many it removed.

## HTTP API reference {#http-api}

The dashboard server exposes a custom HTTP API. This is not a full REST resource model or a Redis protocol. Admin routes use dashboard login/session authentication; client RPC routes use registered server identity and API-key headers. The RPC body is `{"action":"methodName","args":[...]}`; arguments are passed to that client method in order. Unsupported remote methods reject explicitly, while unknown actions return HTTP 400.

### Health and dashboard session

| Method and path | Auth | Body / result |
| --- | --- | --- |
| `GET /health` | None | `{"status":"ok","service":"ssdiskdb"}`; liveness only. |
| `POST /api/login` | None | Local: `{"username":"…","password":"…"}`. Remote: `{"type":"remote","connectionUri":"…"}`. Sets a session cookie on success; returns `409` with `setupRequired` until an admin account exists. |
| `POST /api/setup` | One-time setup token | `{"token":"…","username":"…","password":"…"}`. Creates the first admin account and signs it in; `409` once an account exists. |
| `GET /api/logout` | Session if present | Clears cookie and redirects to `/`. |
| `POST /api/logout` | Session if present | Clears cookie and returns JSON status. |
| `GET /api/keys` | Dashboard session | With `limit`, `cursor`, `search`, `type`, or `namespace`, returns a bounded page `{entries,cursor}`. A request without page parameters retains the legacy unpaged array. |
| `POST /api/keys` | Session; junior role denied | Body supports `type` string/hash/zset with related key/name/value/score fields. |
| `DELETE /api/keys` | Session; junior role denied | Body: `{"key":"<storage key from GET /api/keys>"}`. A hash or sorted-set row deletes that field or member; any other row deletes the whole key. |
| `GET /api/stats` | Dashboard session | Returns process-wide database counters. |
| `GET /api/operations` | Dashboard session | Returns the supported method catalog for the active transport. |
| `POST /api/operations` | Dashboard session and role checks | `{"method":"hset","args":["profile","role","admin"],"confirmed":false}`. Junior writes and non-admin administrative operations are denied; destructive methods require `confirmed:true`. |
| `POST /api/flush` | Admin | Flushes the current local or remote-session database scope. |

### Registered client RPC

`/api/handshake` is `GET`; `/api/heartbeat` and `/api/rpc` are `POST`. They require `X-API-Key` and a registered server identity (`X-Server-ID` for handshake/RPC; heartbeat sends `serverId` in its JSON body). The RPC request is `{"action":"get","args":["key"]}`; success is JSON `{"result":…}`. RPC actions dispatch to methods on the client and are SSDiskDB-specific.

```bash
curl -H "X-API-Key: $SSDISKDB_API_KEY" \
  -H "X-Server-ID: app-server" \
  -H "Content-Type: application/json" \
  -d '{"action":"get","args":["greeting"]}' \
  https://db.example.com/api/rpc
```

The server identity must be registered with `ssdiskdb server add` or the dashboard. A caller that sends no `X-Server-ID` (or `Local`) is matched by IP address. Every caller is scoped to its own namespace (`client:<server ID>:` or `client:<IP>:`); no remote caller reaches the root keyspace. The RPC route returns 403 for denied identities, 400 for unlisted actions, malformed JSON and invalid arguments, and 500 for other failures. Allowlisted data operations pass through the shared namespace wrapper. API-key registration is the authorization boundary; server IDs do not isolate process-wide statistics and are not a substitute for deployment-level tenant controls.

### Administration endpoints

| Method and path | Auth / role | Body |
| --- | --- | --- |
| `GET /api/servers` | Dashboard session | Lists registered server identities, status, and role-filtered API-key display. |
| `POST /api/servers` | Session; junior denied | `{"address":"app-server","apiKey":"optional"}`. |
| `DELETE /api/servers` | Session; junior denied | `{"address":"app-server"}`. |
| `POST /api/servers/toggle-block` | Session; junior denied | `{"address":"app-server"}`. |
| `POST /api/servers/reissue-key` | Admin | `{"address":"app-server"}`; returns a new API key. |
| `GET /api/subaccounts` | Admin | Lists subaccounts. |
| `POST /api/subaccounts` | Session plus admin password verification | `{"username":"…","password":"…","role":"junior","adminPassword":"…"}`. |
| `DELETE /api/subaccounts` | Session plus admin password verification | `{"username":"…","adminPassword":"…"}`. |

### Dashboard login example

```bash
curl -i -c cookies.txt \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"replace-me"}' \
  http://127.0.0.1:8971/api/login

curl -b cookies.txt http://127.0.0.1:8971/api/keys
```

Use HTTPS for non-local access. Endpoint bodies and authorization checks are implementation-specific; there are no backup, restore, monitoring-export, or cluster endpoints.

## Security, authentication, and TLS {#security}

### Authentication and roles

-   Dashboard login uses a local admin credential and supports limited `junior`/`senior` subaccounts. Some mutations are admin-only; junior users are read-only for selected dashboard operations.
-   Remote HTTP RPC and gRPC validate an API key against the registered server ID, or the caller's IP address when no ID is sent. Every remote caller is confined to its own namespace. This is not JWT or a general-purpose user ACL system.
-   Dashboard sessions are stored in `ssdiskdb-config.sqlite` with a 24-hour expiry, so they survive a restart. The cookie is HttpOnly and SameSite Strict, and `Secure` when the dashboard is served over HTTPS. Cross-site browser requests to state-changing APIs are refused.
-   Dashboard passwords are stored as salted scrypt hashes; 0.3 SHA-256 hashes are upgraded at the next sign-in. After 5 failed sign-ins for one username from one address within 15 minutes, sign-in answers `429` with `Retry-After`. There is no audit log. Use a unique strong credential and restrict network access.

### Dashboard HTTPS

From the CLI, `ssdiskdb start --tls-key FILE --tls-cert FILE` (or `SSDISKDB_TLS_KEY`/`SSDISKDB_TLS_CERT`) serves the dashboard over HTTPS and gRPC over TLS. From code, pass key and certificate PEM data through `DashboardTlsOptions`. There is no built-in HTTP-to-HTTPS redirect, Let's Encrypt client or automatic certificate renewal.

```js
import { readFileSync } from "node:fs";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  storagePath: "./data",
  startDashboard: true,
  dashboardPort: 8971,
  dashboardTls: {
    key: readFileSync("./certs/server-key.pem"),
    cert: readFileSync("./certs/server-cert.pem")
  }
});
```

Dashboard listener TLS can also accept a CA, request a client certificate, and configure certificate rejection behavior. Certificate issuance, validation policy, rotation, and renewal remain deployment responsibilities. Node's HTTPS defaults apply unless configured in the code options.

### gRPC TLS and mutual TLS

gRPC server options include `privateKey`, `certChain`, optional `rootCert`, and `requireClientCertificate`. Client options include `rootCert`, optional `privateKey`/`certChain`, and `serverName`. Without TLS, gRPC uses insecure credentials; do not expose that default publicly.

### RESP TLS

RESP defaults to `127.0.0.1`. A non-loopback bind requires both a password and TLS certificate/key. An optional CA enables mutual TLS. RESP AUTH is password-only; it does not implement Redis ACL users.

### Data at rest and in transit

Client-side value encryption (`encryptionKey` and `+encry` URIs) has been removed; passing them throws. Values are stored as written, so protect the database folder with disk or volume encryption and file permissions, and use TLS for network traffic. Values encrypted by 0.3.x raise `LegacyEncryptedValueError`; read them with 0.3.x and the original key, then write them again.

### Dashboard accounts

There is no built-in login. Create the admin account with `ssdiskdb credentials` (before or while the server runs) or with the one-time setup link that `ssdiskdb start` prints. Accounts, allowed servers and dashboard sessions are kept in `ssdiskdb-config.sqlite` inside the database folder.

:::warning

**Deployment warning:** The CLI's local `start` binds its gRPC server to `0.0.0.0:8972`, and without `--tls-key`/`--tls-cert` both it and the dashboard are plaintext. Firewall these ports, pass the TLS flags, or configure trusted TLS termination before remote exposure.

:::

## CLI reference {#cli}

The package executable is `ssdiskdb`. Alongside server and account management, the CLI provides a typed API-method catalog and a JSON-argument data command. It is not a Redis command-line emulator.

| Command | Description | Arguments / options |
| --- | --- | --- |
| `ssdiskdb --help`, `--version` | Show help or package version. | |
| `ssdiskdb start` | Open local LevelDB and start dashboard plus gRPC listener. | `--path`, `--port`, `--grpc-port`, `--tls-key`/`--tls-cert`; optional RESP flags documented below. |
| `ssdiskdb start --remote URL --apiKey KEY --serverId ID` | Connect dashboard to remote HTTP RPC. | Requires API key and registered ID. |
| `ssdiskdb start --grpc HOST:PORT --apiKey KEY --serverId ID` | Connect to gRPC. | CLI has no gRPC TLS certificate flags; use the programmatic API for TLS. |
| `ssdiskdb start --uri URI` | Connect using supported SSDiskDB connection URI. | May use URI as positional argument. |
| `ssdiskdb credentials` | Set dashboard admin username/password. | `--username NAME --password PASSWORD --path PATH`. |
| `ssdiskdb server add ADDRESS [KEY]` | Allow a server identity/IP; generated key if omitted. | `--path PATH`. |
| `ssdiskdb server remove ADDRESS`, `server list` | Remove or list allowed servers and keys. | `--path PATH`. |
| `ssdiskdb subaccount create` | Create dashboard subaccount. | `--username`, `--password`, optional `--role junior|senior`; prompts for admin password. |
| `ssdiskdb subaccount remove USER`, `subaccount list` | Remove or list dashboard subaccounts. | `--path PATH`. |
| `ssdiskdb db methods [--json]` | List methods supported by the SSDiskDB data-operation catalog. | Transactions and Pub/Sub are local-only. |
| `ssdiskdb db call METHOD JSON_ARRAY` | Call an API method using JSON arguments, locally or remotely. | `--path`, or `--remote URL`/`--grpc TARGET` plus `--apiKey` and `--serverId`. Destructive operations require `--yes`. |
| `ssdiskdb ttl KEY` | Print remaining TTL in milliseconds. | `--path PATH`, or the same connection options as `db call`. |
| `ssdiskdb expire KEY MILLISECONDS` | Set relative expiration. | A non-negative whole number; same options as `ttl`. |
| `ssdiskdb persist KEY` | Remove expiration. | Same options as `ttl`. Flags can come before or after the key. |

### Enable RESP from the CLI

```bash
ssdiskdb start --path ./data \
  --resp-port 6379 \
  --resp-host 127.0.0.1
```

For remote RESP, provide `--resp-host`, `--resp-password`, `--resp-key`, and `--resp-cert`; non-loopback binds fail without password and TLS. Optional `--resp-ca` enables client-certificate requests. Without a password, the listener skips AUTH; with a password, clients must send `AUTH password` before commands. RESP errors do not guarantee Redis error-code parity.

## Dashboard {#dashboard}

The dashboard UI contains a paginated all-type key explorer with search/type/namespace filters, an Add Key form (strings, hash fields, sorted-set members), Delete on every row (a hash or sorted-set row deletes that field or member), a JSON-argument Data Operations panel, process-wide read/write counters, allowed-server and subaccount panels, and embedded documentation. Junior writes and admin-only operations are enforced server-side; destructive operations require confirmation. Remote dashboard sessions proxy through an SSDiskDB client and display only operations supported by the active transport.

It does not currently provide backup/restore, TLS certificate management, cluster administration, queue/stream consumer management, Prometheus charts, or a general Redis command console. Do not describe those as dashboard modules.

Start it with `connect({ startDashboard: true })` or `ssdiskdb start`. The default listener is HTTP; secure deployments pass `--tls-key`/`--tls-cert` (or `dashboardTls` in code) or use a carefully configured reverse proxy. Create the admin account with `ssdiskdb credentials` or the one-time setup link before first use; there is no built-in login.

## Storage architecture and performance {#storage}

The database core uses the `level` package backed by LevelDB. LevelDB is an LSM-tree key-value engine: writes are logged and accumulated into sorted tables, while compaction is handled by the underlying engine. SSDiskDB stores encoded records and internal TTL index keys in this database. Accounts, allowed servers and dashboard sessions live in a small SQLite file in the same folder, so the CLI can manage them while the server is running.

### Write path

Client values are serialized/encoded, then written as LevelDB records. Some String bulk operations use LevelDB batches.

### Read path

Records are decoded and checked for TTL. Optional bounded LRU caching is available; it is disabled by default.

### Expiration

Expiration metadata and index rows are persisted. Lazy read checks and a bounded cleanup worker remove expired data.

### Concurrency

Locks are in-process. LevelDB's directory lock prevents a second independent process from opening the same store.

There is no exposed compaction-control or disk-management API, online backup/restore workflow, replication log, snapshot export, or multi-node recovery protocol. Use filesystem-level backup only with a documented, consistent procedure and test restoration separately.

### Metrics and benchmarks

`stats()` reports in-process counters for reads, writes, deletes, expired keys, cache hits/misses, bytes, TTL cleanup, and a current-second operation counter. There is no Prometheus/OpenMetrics endpoint or durable metrics store. Historical benchmark data is in [benchmark/results.md](https://github.com/manojgowdain/ssdiskdb/blob/main/sdk/benchmark/results.md); it records a core SET/GET throughput regression after storage changes and does not measure newer collections or RESP. Treat it as historical, not a performance promise.

## Docker and production deployment {#deployment}

Docker Compose runs one SSDiskDB process, publishes dashboard port 8971, and mounts `./ssdb-local-db` at `/data/ssdb-local-db`. Keep the data volume when recreating the container. The image declares dashboard port 8971 only; default Compose does not start or publish RESP. The container entrypoint honors `SSDISKDB_PORT` and `SSDISKDB_DATA_DIR`; changing the port or data directory also requires updating the corresponding Compose port or volume mapping and health-check expectations.

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f
docker compose down
```

A reverse proxy such as Nginx or Caddy can terminate HTTPS, but SSDiskDB does not configure or manage that proxy. Restrict dashboard, gRPC, and RESP ports with firewalls; use authenticated TLS for network clients; store API keys and passwords as secrets; make regular backups with a verified restore procedure.

No Kubernetes manifests, Helm chart, cluster membership, replication, sharding, automatic failover, or capacity rebalancing are shipped. Do not run multiple processes against the same LevelDB directory.

## Troubleshooting {#troubleshooting}

| Symptom | Checks |
| --- | --- |
| `LEVEL_LOCKED` or database path busy | Stop other processes using the same LevelDB directory. Use one owner process and connect through a transport. |
| Dashboard port already in use | Choose another `--port` or stop the conflicting process; confirm Docker port mappings. |
| Remote API returns 403 | Check API key, exact registered server ID/IP, and whether the identity is blocked. |
| gRPC authentication/TLS failure | Check Bearer API key metadata, server ID, CA trust, certificate name, and mTLS configuration. |
| `LegacyEncryptedValueError` on read | The value was encrypted by 0.3.x. Read it with 0.3.x and the original key, then write it again with this release. |
| Dashboard shows only "Create admin account" | No admin account exists yet. Run `ssdiskdb credentials --username NAME --password PASSWORD` or open the setup link printed by `ssdiskdb start`. |
| RESP non-loopback listener fails to start | Set a password and valid TLS key/cert; add a client CA only when using mutual TLS. |
| Expired record appears missing | TTL is milliseconds; `ttl()` returns -2 for absent/expired and -1 for persistent. |
| Deno native LevelDB addon fails on Windows | The local runtime is not verified for all platforms; use Node.js as the database owner. |
| Docker data seems lost | Check the bind mount/volume path and avoid deleting `ssdb-local-db`. |

There is no supported corruption-repair, online restore, or automatic data-import command. Preserve the original data directory and diagnose storage errors before attempting recovery.

## Upgrading to 0.4 {#upgrading}

Back up the database folder before the first start with 0.4. On first open, 0.4 re-encodes two kinds of 0.3 keys, once:

- Keys of remote clients whose server ID contains `:` or `%` (IPv6 addresses, for example) move to the encoded `client:<id>:` prefix, with their TTLs.
- Hash and sorted-set keys are rewritten with an escaped name (`h:<escaped name>:<field>`). Each 0.3 key is split at its last `:`, as 0.3 read it. Keys whose name contained `:` are listed in `ssdiskdb-migration-field-keys.json` in the database folder so you can check the split. The rewrite is recorded in the data itself and runs only once, even if `ssdiskdb-config.sqlite` is lost.

Behaviour changes to plan for:

- A remote caller with no server ID (or `Local`) is matched by IP address and scoped to `client:<IP>:`. In 0.3 it reached the root keyspace.
- `del`/`unlink` delete keys of any type and return 0 for a missing key; `hdel`/`zdel` return 0 for a missing field or member.
- `keys`, `dbsize`, `randomkey` and `type` cover every data type.
- `exists`, `expire`/`pexpire`/`expireat`, `ttl`/`pttl`, `persist` and `rename`/`renamenx` act on a key of any type (0.3: strings only).
- Counters refuse non-integer values and amounts; scores must be finite; geo coordinates and bit offsets are range-checked.
- Inside `multi()`, every write is queued.
- Stream IDs are validated and monotonic, and `xread` is exclusive of the given ID. `pfmerge` keeps the destination's members. `unsubscribe(channel)` removes every listener.
- RESP `TTL` answers in seconds.
- New dashboard usernames may only use letters, digits, `.`, `_`, `@` and `-`.

The [changelog](https://github.com/manojgowdain/ssdiskdb/blob/main/sdk/CHANGELOG.md) has the full list.

## Redis compatibility {#compatibility}

Compatibility target here is descriptive only; no full reference-server differential suite validates the implementation. Redis RDB/AOF files are not LevelDB data and cannot be opened directly.

| Feature | Status | Boundary |
| --- | --- | --- |
| Strings and key operations | Partial | Redis-inspired method subset; `SET` options, type-aware `DEL`/`TYPE`/`KEYS`, but no key-wide expiry for collections. |
| Hashes, lists, sets, sorted sets | Partial | Basic methods only; some collections rewrite whole values. |
| Transactions / WATCH | Experimental | Not an atomic Redis transaction or connection-scoped context. |
| Pub/Sub | Experimental | In-process only; RESP SUBSCRIBE answers an error; no remote delivery. |
| RESP2 | Partial | Limited arrays-of-bulk-strings and common commands; not full protocol or command semantics. |
| RESP3 | Unsupported | No negotiation or RESP3 types. |
| Lua, Redis Functions, modules, Redis Stack | Unsupported | No EVAL, ACL parity, Search, TimeSeries, Bloom, or vector modules. |
| Persistence, replication, cluster, Sentinel | Unsupported | LevelDB only; no Redis files, replication, sharding, or HA. |

### Limited RESP2 command set

Current dispatcher includes: `AUTH`, `PING`, `ECHO`, `SELECT 0`, `SET key value [NX|XX] [GET] [EX s|PX ms|KEEPTTL]`, `GET`, `MSET`, `MGET`, `DEL`, `UNLINK`, `EXISTS`, `TTL` (seconds), `PTTL`, `EXPIRE`, `PEXPIRE`, `PERSIST`, `TYPE`, `INCR`, `DECR`, `INCRBY`, `DECRBY`, `APPEND`, `STRLEN`, selected Hash/List/Set commands, `ZADD key score member [score member ...]`, `ZREM`, `ZRANGE`, `ZSCORE`, `ZRANK` (nil when missing), `ZCARD`, `PUBLISH`, `KEYS`, `DBSIZE`, `FLUSHDB`, `FLUSHALL`, and `QUIT`. Inline commands (as typed into `nc`) are accepted. A connection that sends an HTTP request line or `Host:` header is closed before anything else it sent runs, so a web page cannot use the listener. `SELECT` only accepts database 0; `SUBSCRIBE` and `PSUBSCRIBE` answer `ERR SUBSCRIBE is not supported; use the Node API`. No promise of compatibility with any particular Redis client library is made.

For migration planning, use the repository's [Redis parity matrix](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/REDIS_PARITY_MATRIX.md) and [migration guide](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/REDIS_MIGRATION.md). Test the exact commands, errors, TTL behavior, and concurrency requirements used by your application.

## SDK and language support {#sdk-support}

| Language/package | Status | Notes |
| --- | --- | --- |
| Node.js JavaScript | Supported | npm package `@manojgowdain/ssdiskdb`; ESM and CommonJS. |
| TypeScript | Supported | Declarations included with the Node.js package. |
| Deno / JSR | Partial | Package/source entrypoints exist; local native LevelDB runtime has platform-specific limitations and is not verified across all environments. |
| Python, Rust, Go, Java, PHP, .NET | No official SDK | Not provided by this repository. |
| MCP | Not supported | No MCP server or integration in this repository. |

gRPC is a transport protocol, not an official SDK for every language. Other languages can call the typed RPCs or the generic `Call` RPC from the checked-in protobuf contract; transactions and Pub/Sub are local-only.

## References and project documentation {#references}

-   [Source repository and issues](https://github.com/manojgowdain/ssdiskdb)
-   [Scoped npm package](https://www.npmjs.com/package/@manojgowdain/ssdiskdb)
-   [JSR package](https://jsr.io/@manojgowdain/ssdiskdb)
-   [LevelDB project](https://github.com/google/leveldb)
-   [README and API detail](https://github.com/manojgowdain/ssdiskdb/blob/main/sdk/README.md)
-   [Documentation audit](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DOCUMENTATION_AUDIT.md)
-   [Documentation feature matrix](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DOCUMENTATION_FEATURE_MATRIX.md)
-   [Redis parity matrix](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/REDIS_PARITY_MATRIX.md)
-   [Security review notes](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/SECURITY_AUDIT.md)
-   [Historical benchmark results](https://github.com/manojgowdain/ssdiskdb/blob/main/sdk/benchmark/results.md)
-   [Maintainer website](https://manojgowda.in/)
