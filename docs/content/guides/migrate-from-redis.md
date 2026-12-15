---
title: "How to Migrate from Redis to SSDiskDB"
description: "Move a Redis app to SSDiskDB: list the commands it uses, point your Redis client at SSDiskDB with a server ID and API key, copy and verify the data with TTLs."
keywords: ["migrate Redis to SSDiskDB","Redis data migration tool","Redis compatible database Node.js","node-redis SSDiskDB","redis-py SSDiskDB","copy Redis keys with TTL","verify Redis migration"]
slug: /guides/migrate-from-redis/
sidebar_position: 1
---

SSDiskDB speaks the Redis protocol, so most Redis applications move by changing one address: the `redis://` URL their Redis library connects to. This guide shows how to check that your application is one of them, switch it, and copy your data.

What SSDiskDB does not have: Lua scripts, stream consumer groups, cluster mode, replication and databases other than 0. Applications that need those need changes. The full list is in [Redis compatibility](/resp/#not-supported).

## 1. Check which commands your application uses {#check-commands}

Redis counts every command it serves. Run your normal workload against Redis, then:

```bash
npx ssdiskdb migrate commands --source redis://localhost:6379
```

It reads Redis's `INFO commandstats` and prints one line per command: `ok` or `UNSUPPORTED`, the command name and how many times it was called. `--json` prints the same as JSON. The counts cover the time since Redis last restarted or reset its statistics.

What to do with each `UNSUPPORTED` command:

| Command | What to do |
| --- | --- |
| `EVAL`, `EVALSHA`, `FUNCTION`, `FCALL` | Lua is not available. Replace the script with `MULTI`/`EXEC` and `WATCH`, or with an [atomic batch](/api/transactions/). Libraries that run scripts internally (BullMQ, redis-py `Lock`) cannot be used. |
| `XGROUP`, `XREADGROUP`, `XACK`, … | No consumer groups. Read with `XREAD` and keep each consumer's last ID yourself, or use a list with `BLMOVE` as a work queue. |
| `SELECT` with a database other than 0 | Give each application its own [server ID](/resp/#sign-in): each server ID has its own keys. |
| Administrative commands (`CONFIG SET`, `SLOWLOG`, `CLUSTER`, …) | Ignore them if only your tooling sends them. |
| Anything else | Check [the command list](/resp/#commands) for an equivalent, or move that code to a [native client](/sdks/). |

Commands that exist but behave differently are listed in [Differences from Redis](/resp/#differences). Read them before you switch; the ones most likely to matter are that one name can hold several types (no `WRONGTYPE` between types), `WATCH` compares contents, and a single command may carry at most 1,023 arguments.

While you test against SSDiskDB, `npx ssdiskdb info` lists every unknown command a client sent under `stats.unsupportedCommands`, and `/metrics` exports `ssdiskdb_resp_unsupported_commands_total`.

## 2. Start SSDiskDB with a Redis port {#start}

The simplest way is the background service. It opens a Redis port automatically, with a generated password:

```bash
npm install -g @manojgowdain/ssdiskdb
ssdiskdb service install
ssdiskdb service url
```

The port is 6379, or **6380 when 6379 is taken**, which it is if Redis still runs on the same machine. `ssdiskdb service url` prints the address with its password. See [Run in the background](/guides/run-in-background/).

Or start it in a terminal with a port of your choice:

```bash
npx ssdiskdb start --resp-port 6380
```

## 3. Give your application a server ID {#server-id}

A server ID and its API key are the username and password your application signs in with. Its keys are then kept apart from other applications', and the same keys are reachable from the HTTP API, gRPC and the native clients with the same server ID.

```bash
ssdiskdb server add my-app
```

This prints the API key once. You can also create server IDs in the dashboard under [Allowed servers](/dashboard/#servers), and block or remove them there; a blocked server ID's open Redis connections are cut off within a second.

To use the main keyspace instead, sign in as `default` with the listener password (the one `ssdiskdb service url` prints).

## 4. Point your Redis client at SSDiskDB {#connect}

Change only the connection URL:

```js
// Before
const redis = createClient({ url: "redis://localhost:6379" });
// After
const redis = createClient({ url: "redis://my-app:<api-key>@localhost:6380" });
```

The same works in every Redis library: `new Redis(url)` in ioredis, `redis.Redis.from_url(url)` in redis-py, `redis.ParseURL(url)` in go-redis. No other setting needs to change: SSDiskDB speaks both RESP2 and RESP3, so leave the protocol option as it is. node-redis, ioredis, redis-py (sync and asyncio) and connect-redis were tested; go-redis, Jedis, Lettuce and StackExchange.Redis were not. See [connection examples](/resp/#connect) for each language.

For a server on another machine, SSDiskDB requires TLS and a password on the Redis port: start it with `--resp-host 0.0.0.0 --resp-key key.pem --resp-cert cert.pem` and `SSDISKDB_RESP_PASSWORD` set, and connect with `rediss://`. See [TLS and remote access](/resp/#tls).

Run your application's test suite against SSDiskDB before switching production traffic.

## 5. Copy the data {#copy}

Start with a dry run. It reads every key and reports what would happen without writing anything:

```bash
npx ssdiskdb migrate redis --source redis://localhost:6379 --target redis://my-app:<api-key>@localhost:6380 --dry-run
```

Then migrate, verify and keep a report:

```bash
npx ssdiskdb migrate redis \
  --source redis://localhost:6379 \
  --target redis://my-app:<api-key>@localhost:6380 \
  --verify --report migration.json
```

With a server ID in the target URL, the keys land in that server ID's namespace, where your application will look for them. With `default:<password>` they land in the main keyspace. A run that copied three keys printed:

```text
  scanned 3 | migrated 3 {"string":1,"hash":1,"list":1} | skipped (already in target) 0 | expired 0 | vanished 0 | failed 0 | unsupported 0
Verification: OK - source keys 3, target keys 45, checked 3, matched 3
  missing 0 | type mismatch 0 | value mismatch 0 | ttl mismatch 0 | unsupported 0
```

The target can also be a database folder (`--path ./data/ssdiskdb` instead of `--target`); if `ssdiskdb start` already runs on that folder, the CLI writes through it.

| What | Behaviour |
| --- | --- |
| Types | Strings, hashes, lists, sets and sorted sets are copied. Streams, module types (RedisJSON, Bloom, …) and any other type are listed as **unsupported** with their keys; nothing is dropped silently. |
| TTLs | Each key keeps its absolute expiry time. A key that expires during the migration counts as `expired`. |
| Binary values | Copied byte for byte. Binary **keys**, hash fields and sorted-set members cannot be stored and are reported as failed. |
| Scores | Sorted-set scores of `inf`/`-inf` cannot be stored (SSDiskDB scores are finite) and are reported as failed. |
| Existing keys | `--on-conflict skip` (default) leaves them and lists them; `overwrite` replaces them; `fail` stops at the first one. |
| Selection | `--match <glob>` copies only matching keys. |
| Batches | `--batch <n>` keys per SCAN round (default 500), 8 keys in parallel. |
| Errors | Each key is retried `--retries` times (default 3) with backoff, reconnecting if needed; then it is reported as failed with the error. |
| Progress | Printed after every batch. |
| Exit code | 1 if any key failed, the migration stopped, or verification found differences. |

Source and target URLs can also come from `SSDISKDB_MIGRATE_SOURCE` and `SSDISKDB_MIGRATE_TARGET`, which keeps passwords and API keys out of the process list. Reports and progress lines never contain them.

**Consistency.** The source is read with `SCAN` while it may still change, so a migration is not a point-in-time copy. Stop writes to Redis during the final migration (or migrate, switch, then migrate again with `--on-conflict overwrite` for keys that changed), and verify afterwards.

## 6. Verify {#verify}

`--verify`, or `npx ssdiskdb migrate verify --source … --target …` at any time, compares every supported source key with the target. It checks presence, type, the full value or collection contents (list order, set and hash members, sorted-set scores) and that expiry times agree within `--ttl-tolerance` milliseconds (default 5000). The JSON report lists the keys in each category.

## 7. Cut over {#cut-over}

1. Keep Redis as the source of truth until verification passes.
2. Switch the application's URL. Watch error rates, latency and the unsupported-command counter (`ssdiskdb info`, `/metrics`).
3. To roll back, point the URL back at Redis. There is no SSDiskDB-to-Redis copy tool; `ssdiskdb export` writes JSON Lines if you need the data elsewhere.

## Optional: use the native clients for new code {#native}

Your Redis code can stay as it is. For new code, the [Node.js](/sdks/nodejs/), [Python](/sdks/python/) and [Go](/sdks/go/) clients, the [HTTP API](/rest-api/) and [gRPC](/grpc/) reach the same keys with the same server ID and add what the Redis protocol cannot express: JSON values of any type, TTLs on any type and on single hash fields, conditional atomic batches, and in Node.js an embedded database with no network hop. The [API reference](/api/) shows each operation in every form, with its Redis equivalent.

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";
const db = new SSDiskDB("./data/ssdiskdb"); // in-process, or connect() to a running server

// A value written by a Redis client is a string (or a Buffer for binary data)
await db.get("user:1");                       // "Ada"
// The native API stores any JSON value; Redis clients read it as JSON text
await db.set("user:1:profile", { name: "Ada", plan: "pro" }, { ttl: 3_600_000 });
```

## What to expect to change {#differences}

- Lua-based code and libraries (BullMQ, redis-py `Lock`) must be replaced.
- Stream consumer groups must be replaced.
- One name can hold several types at once; code that relies on `WRONGTYPE` errors to detect a type will not get them.
- A command may carry at most 1,023 arguments; split very large `MSET`, `SADD` or `DEL` calls.
- `HSCAN`, `SSCAN` and `ZSCAN` return the whole collection in one reply.
- Only database 0 exists; use server IDs to separate applications.
- `FLUSHALL` signed in with the listener password erases every server ID's keys; signed in with a server ID it erases only that server ID's keys.
- Values written by the native clients as numbers or objects come back over Redis as their JSON text.

See [Redis compatibility](/resp/) for the complete command list and every difference.
