---
title: "SSDiskDB Integration Guide for AI Coding Agents"
description: "Instructions for AI coding agents integrating SSDiskDB into a Node.js project: install, connection modes, setup code, cache-aside, API cheat sheet and rules."
keywords: ["SSDiskDB AI agent","SSDiskDB integration guide","llms.txt SSDiskDB","integrate SSDiskDB","SSDiskDB cache-aside","Node.js SSD cache"]
slug: /ai/
sidebar_position: 1.5
sidebar_label: "For AI agents"
---

This page is written for AI coding agents (Claude Code, Cursor, Copilot and others). Point your agent at it:

```text
Read https://ssdiskdb.js.org/ai/ and integrate SSDiskDB into this project.
```

It contains everything needed to add SSDiskDB to a Node.js project correctly. The full details are in the [reference](/reference/) and the [API reference](/api/). A short index for tools lives at [/llms.txt](https://ssdiskdb.js.org/llms.txt).

## Which version {#version}

The released server is **0.5**: install `@manojgowdain/ssdiskdb@0.5`, always with `@0.5`. Without it, npm and JSR give 1.0.0, which is only a client: no server, no `ssdiskdb` command, no embedded mode. The [1.0 server](/ssdiskdb-1-0/), with a Rust engine, is a preview. The Python client is 1.0.0. In 1.0 clients `ssdiskdb://` means gRPC on port **8972**. The stable Go client is still `v0.1.0`: use port **8971** with it.

## Instructions for the agent {#instructions}

1. Read this whole page before changing code.
2. Pick a mode with [Choose a mode](#choose-a-mode). Default to **embedded** unless the project runs more than one process that needs the same data.
3. Install the package, then add a single database module (one client for the whole process). Follow [Embedded integration](#embedded) or [Server integration](#server).
4. Use the [rules](#rules) below. Most of them prevent a real bug.
5. Run the [smoke test](#verify) and report what you ran.
6. Never print, log or commit API keys or passwords. Read them from environment variables.

## What SSDiskDB is {#what}

SSDiskDB is a disk-first key-value database built on LevelDB ("Persistent Storage. Intelligent Caching."). Data lives on the server's SSD/NVMe, not in RAM, so the data set can be much larger than memory and survives restarts. An optional in-memory cache (LRU or LFU) keeps the hottest keys in RAM. Prefer the native API (`import SSDiskDB from "@manojgowdain/ssdiskdb"; const db = new SSDiskDB("./data")`); a RESP2 listener exists for existing Redis applications.

```text
Application → SSDiskDB → optional cache (RAM) → LevelDB → SSD / NVMe
```

- **Package:** `@manojgowdain/ssdiskdb` on [npm](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) and [JSR](https://jsr.io/@manojgowdain/ssdiskdb). ESM, CommonJS and TypeScript types are included.
- **Data types:** strings and integer counters, hashes, lists, sets, sorted sets, JSON documents, streams, geospatial sets, bitmaps, exact-count sets.
- **TTL** on every type, in **milliseconds**, stored on disk.
- **Remote access** over gRPC (recommended) or HTTP RPC, with an API key and a private namespace per connecting server.
- **Tools:** the `ssdiskdb` CLI and a browser dashboard on port 8971.

Use it for:

- a persistent application cache in front of a slower primary database or API;
- local key-value storage for a Node.js service;
- data that should survive restarts without running Redis.

Do not use it as:

- a drop-in Redis replacement: only a subset of commands exists;
- a replicated or multi-node database;
- a SQL database, or the source of truth for data you cannot rebuild.

## Choose a mode {#choose-a-mode}

Only **one process** can open a database folder. That decides the mode.

| The project is… | Use | How |
| --- | --- | --- |
| One long-running Node.js process (an API server, a worker, a CLI) | **Embedded** | `connect({ storagePath })` inside the app |
| Several processes or services sharing data (PM2 or Node cluster workers, microservices, several containers) | **Server** | Run `ssdiskdb start` once; every app connects with a URI |
| Serverless functions (Lambda, Vercel, Cloudflare Workers) | **Server**, or don't use SSDiskDB | Functions have no persistent local disk and run as many instances |
| Deno | Embedded or server | `jsr:@manojgowdain/ssdiskdb@0.5`; LevelDB's native module has a known limitation on Windows |

## Install {#install}

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

```bash
deno add jsr:@manojgowdain/ssdiskdb@0.5
```

To run SSDiskDB as a standalone server instead of inside an app:

```bash
npx ssdiskdb start --path ./data                              # any OS with Node.js
curl -fsSL https://ssdiskdb.js.org/install.sh | bash          # Linux or macOS
curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash   # Docker
```

## Embedded integration {#embedded}

Create one module that owns the client and closes it on shutdown.

```js
// db.js (ESM). For CommonJS: const { connect } = require("@manojgowdain/ssdiskdb");
import { connect } from "@manojgowdain/ssdiskdb";

export const db = await connect({
  storagePath: process.env.SSDISKDB_PATH ?? "./data/ssdiskdb",
  cache: { enabled: true, maxEntries: 10_000 } // optional: keep hot keys in RAM
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await db.close();
    process.exit(0);
  });
}
```

In TypeScript, type the client as `SSDiskDBClient`:

```ts
import { connect, type SSDiskDBClient } from "@manojgowdain/ssdiskdb";
```

Add the data folder (for example `data/`) to `.gitignore`.

### Cache in front of a database or API {#cache-aside}

```text
request → SSDiskDB hit? → yes → return it
                       → no  → load from the primary database → store with a TTL → return it
```

```js
import { db } from "./db.js";

/** Returns the cached value for `key`, or loads it, stores it for `ttlMs` and returns it. */
export async function cached(key, ttlMs, load) {
  const hit = await db.get(key);
  if (hit !== undefined) return hit;
  const value = await load();
  if (value !== undefined) await db.set(key, value, { ttl: ttlMs });
  return value;
}

// Read through the cache:
const user = await cached(`user:${id}`, 10 * 60_000, () => primaryDb.users.findById(id));

// After changing the source of truth, drop the stale entry:
await primaryDb.users.update(id, changes);
await db.del(`user:${id}`);
```

## Server integration {#server}

Run one server that owns the folder. It serves the dashboard on port 8971 and gRPC on port 8972.

```bash
npx ssdiskdb start --path ./data --cache 10000   # --cache keeps up to 10,000 hot keys in RAM (optional)
npx ssdiskdb credentials --username admin --password "<a-strong-password>" --path ./data   # dashboard login
npx ssdiskdb server add app-server --path ./data   # prints the API key ONCE: store it as a secret
```

Each app connects with a connection URI from an environment variable:

```bash
# .env (never commit it)
SSDISKDB_URL=ssdiskdb+grpc://<api-key>@localhost:8972/app-server
```

```js
import { connect } from "@manojgowdain/ssdiskdb";

export const db = await connect(process.env.SSDISKDB_URL);
```

| URI | Transport | Port |
| --- | --- | --- |
| `ssdiskdb+grpc://KEY@HOST:8972/SERVER_ID` | gRPC (recommended) | 8972 |
| `ssdiskdb://KEY@HOST:8971/SERVER_ID` | HTTP RPC (legacy) | 8971 |

- Every remote client works inside its own namespace (`client:<server ID>:`). Two server IDs never see each other's keys. Use one server ID per application or service.
- Docker Compose publishes only port 8971. Use the `ssdiskdb://` URI, or add `"8972:8972"` to `ports` for gRPC.
- The gRPC listener binds to `0.0.0.0` and is plaintext unless the server starts with `--tls-key FILE --tls-cert FILE`. Keep it on a private network or enable TLS.

## API cheat sheet {#api}

All methods return promises. Keys are strings. Values are JSON-compatible data or a `Buffer`.

| Task | Call |
| --- | --- |
| Set, with optional expiry | `set(key, value, { ttl: 60_000 })`; `nx: true` only if absent, `xx: true` only if present |
| Get | `get(key)` returns `undefined` when missing or expired |
| Delete / check | `del(key)` returns `1` or `0`; `exists(key)` returns a boolean |
| Counters | `incr(key, by?)`, `decr(key, by?)` for integers only |
| Expiry | `expire(key, ms)`, `ttl(key)` (`-2` missing, `-1` no expiry, else ms left), `persist(key)` |
| Bulk | `mget(keys)`, `mset([[key, value], ...])`, `mdelete(keys)`, `batch([{ type: "set", key, value }, { type: "delete", key }])` (atomic) |
| Iterate | `scan({ prefix, limit, cursor })` returns `{ entries, cursor }`; `streamScan({ prefix })` is an async iterator |
| Hashes | `hset(name, field, value)`, `hget`, `hdel`, `hgetall(name)`, `hmset(name, object)`, `hincrby(name, field, n)` |
| Sorted sets | `zset(name, member, score)`, `zscore`, `zincrby`, `zrange(name, 0, 9)`, `zrevrange(name, 0, 9, { withScores: true })`, `zrangebyscore(name, min, max, { count })`, `zrank`, `zrevrank`, `zcard`, `zrem` |
| Atomic writes | `atomic({ checks: [{ key, equals \| exists }], operations: [{ type: "set" \| "delete" \| "incr" \| "hset" \| "hdel" \| "hincrby", ... }] })` returns `{ ok, results }`; `cas(key, expected, value)` returns a boolean |
| Lists | `lpush(name, [values])`, `rpush`, `lpop`, `rpop`, `lrange(name, 0, -1)`, `llen` |
| Sets | `sadd(name, [values])`, `srem`, `smembers`, `sismember`, `scard` |
| JSON documents | `jsonset(key, value, "$.path"?)`, `jsonget(key, "$.path"?)`, `jsondel` |
| Streams | `xadd(key, fields)` returns an ID; `xrange(key, "-", "+")`, `xread({ [key]: id })` |
| Geo | `geoadd(key, [{ longitude, latitude, member }])`, `geodist`, `geosearch(key, lon, lat, radius, "km")` |
| Pub/Sub (embedded only) | `subscribe(channel, (message) => ...)` returns a handle with `unsubscribe()`; `publish(channel, "text")` |
| Inspect | `type(key)`, `keys(pattern?)`, `dbsize()`, `getAllKeysPage({ limit, cursor, search, type })`, `stats()` |
| Shut down | `close()` |

`ssdiskdb db methods` prints the full method catalog. Every catalog method works over gRPC and HTTP RPC.

## Rules that prevent bugs {#rules}

1. **TTLs are milliseconds**, not seconds: `{ ttl: 60_000 }` is one minute.
2. **Missing keys return `undefined`**, not `null`. Test with `=== undefined`. Don't store `undefined`.
3. **Store JSON-compatible values or Buffers.** Convert `Date`, `Map`, `Set` and class instances yourself (for example, store `date.toISOString()`).
4. **One client per process, one process per folder.** LevelDB locks the folder, so a second process cannot open it (a second `ssdiskdb start` exits with "already running"). Share data through server mode instead.
5. **Always `await db.close()`** on shutdown and at the end of scripts and tests. It stops the TTL worker and releases the folder.
6. **Use `atomic()`/`cas()` for all-or-nothing writes.** They work locally and remotely. Pub/Sub and `multi`/`exec`/`watch` are embedded-only, and MULTI/EXEC is not atomic.
7. **In 0.x the cache is off by default; the 1.0 engine turns it on by itself within a RAM limit (`--memory`) and needs no setting.** For 0.x: Enable it with `cache: { enabled: true, maxEntries: 10_000 }` (embedded; `maxEntries` alone does not enable it) or `ssdiskdb start --cache 10000` (server). It is a speed-up only; data is always on disk.
8. **Don't list everything in production code.** `getAllKeys()` and `keys()` read the whole keyspace; use `scan` or `getAllKeysPage` with a `limit`.
9. **`incr`/`decr` work on integers only.** A non-integer stored value is an error and is left unchanged.
10. **Hash and sorted-set names may contain `:`.** `hset("a:b", "c", 1)` and `hset("a", "b:c", 1)` are different records.
11. **Prefer the native API over Redis clients for new code.** It keeps value types and has every feature. Existing Redis code can keep its Redis library: connect with `redis://<server-id>:<api-key>@host:6379` (the background service opens that port; otherwise `ssdiskdb start --resp-port 6379`). Commands and differences: https://ssdiskdb.js.org/resp/. Other languages: Python and Go clients, or the HTTP API at `/v1` (https://ssdiskdb.js.org/api/).
12. **Secrets come from the environment.** API keys appear once, when created, and belong in a secret store or `.env` file that is ignored by git.

## Verify the integration {#verify}

Run this once after integrating, then delete it:

```js
import { db } from "./db.js";

await db.set("smoke:test", { ok: true }, { ttl: 5_000 });
console.log(await db.get("smoke:test")); // { ok: true }
console.log(await db.ttl("smoke:test") > 0); // true
await db.del("smoke:test");
await db.close();
```

In server mode, also open the dashboard at `http://localhost:8971` and check that the keys appear under the app's namespace.

## More {#more}

- [Reference](/reference/): every option, method, CLI command and limit.
- [Caching with SSDiskDB](/use-cases/caching/) and [How to set TTL](/guides/how-to-set-ttl-in-ssdiskdb/).
- [gRPC](/grpc/), [security](/security/) and [TLS](/security/tls/).
- Source and issues: [github.com/manojgowdain/ssdiskdb](https://github.com/manojgowdain/ssdiskdb).
- Why SSDiskDB exists: [SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching), by [Manoj Gowda](https://manojgowda.in/).
