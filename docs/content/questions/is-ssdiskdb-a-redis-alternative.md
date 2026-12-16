---
title: "Is SSDiskDB a Redis Alternative? Honest Answer"
description: "Yes for most Redis apps: SSDiskDB speaks RESP2 and RESP3, so Redis libraries connect unchanged. What works and what does not: Lua, consumer groups, cluster."
keywords: ["is SSDiskDB a Redis alternative","SSDiskDB vs Redis","Redis compatible database Node.js","can SSDiskDB replace Redis","is SSDiskDB fully Redis compatible","Redis client SSDiskDB"]
slug: /questions/is-ssdiskdb-a-redis-alternative/
sidebar_position: 2
---

Yes, for most applications that use Redis as a data store, cache, session store or message channel. SSDiskDB is an independent disk-first database, not a copy of Redis, but it speaks the Redis protocol: Redis libraries connect to it with a `redis://` URL and need no code changes for the [170 commands](/resp/#commands) it implements.

## Can existing Redis clients connect? {#clients}

Yes, over RESP2 or RESP3. node-redis (5 and 6), ioredis, redis-py (sync and asyncio), go-redis and connect-redis sessions were tested against a running server, including transactions with `WATCH`, Pub/Sub, blocking pops and streams. Jedis, Lettuce and StackExchange.Redis were not tested yet. A client signs in with a server ID and API key (`redis://<server-id>:<api-key>@host:6379`) and sees the same keys as the HTTP API, gRPC and the native clients.

## What does not work? {#limits}

- Lua scripts (`EVAL`, `EVALSHA`), and libraries built on them such as BullMQ and redis-py's `Lock`.
- Stream consumer groups (`XGROUP`, `XREADGROUP`).
- Cluster mode, replication and databases other than 0.
- Modules other than `JSON.SET`, `JSON.GET` and `JSON.DEL`.

Some commands behave differently, for example one name can hold several types at once, and `WATCH` compares contents. They are listed in [Differences from Redis](/resp/#differences). `npx ssdiskdb migrate commands --source redis://…` checks your application's commands against your Redis server's own statistics.

## Can I move my Redis data? {#data}

Yes: `npx ssdiskdb migrate redis` copies strings, hashes, lists, sets and sorted sets with their TTLs, reports other types instead of dropping them, and verifies the result. SSDiskDB cannot read RDB or AOF files directly.

## Do I have to use the Redis protocol? {#native}

No. The same data is reachable over the [HTTP API](/rest-api/), [gRPC](/grpc/) and the [Node.js](/sdks/nodejs/), [Python](/sdks/python/) and [Go](/sdks/go/) clients, which add JSON values of any type, TTLs on single hash fields and conditional atomic batches. In Node.js the database can also run inside your process. Keep your Redis code and use whichever fits new code.

## Related documentation {#related}

- [Redis compatibility](/resp/)
- [Migrate from Redis](/guides/migrate-from-redis/)
- [Moving a Redis workload to SSDiskDB](/use-cases/redis-alternative/)
