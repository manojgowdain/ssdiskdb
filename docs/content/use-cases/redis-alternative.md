---
title: "Moving a Redis Workload to SSDiskDB"
description: "When a Redis workload fits SSDiskDB, how your Redis library connects to it unchanged with a redis:// URL, and how to copy the data with TTLs and verify it."
keywords: ["Redis alternative for Node.js","migrate from Redis","disk-based Redis compatible database","Redis to LevelDB","persistent Redis alternative","Redis client compatible database"]
slug: /use-cases/redis-alternative/
sidebar_position: 1
---

SSDiskDB is a disk-first database built on LevelDB that speaks the Redis protocol. Your application keeps its Redis library (node-redis, ioredis, redis-py, go-redis, …) and its code; only the `redis://` address changes. The same data is also reachable over HTTP, gRPC and the Node.js, Python and Go clients.

## When it fits {#fit}

- The data set is larger than you want to pay RAM for, and reads can tolerate SSD latency for colder keys.
- Data must survive restarts without configuring RDB or AOF persistence.
- The application uses [supported commands](/resp/#commands): strings and counters, keys and TTLs, hashes, lists, sets, sorted sets, streams (without consumer groups), geospatial sets, bitmaps, HyperLogLog, `JSON.SET`/`GET`/`DEL`, `MULTI`/`EXEC`/`WATCH`, Pub/Sub and blocking commands such as `BLPOP`.
- One server is enough (no replication or clustering yet).

It fits less well when you need Lua scripts (and libraries built on them, such as BullMQ), stream consumer groups, Redis Cluster or replication, databases other than 0, Redis modules beyond basic JSON, or in-memory latency for every key. See [Not supported](/resp/#not-supported) and [Differences from Redis](/resp/#differences).

## How to switch {#switch}

1. `npx ssdiskdb migrate commands --source redis://…` lists the commands your application sends that SSDiskDB lacks.
2. `ssdiskdb service install` runs SSDiskDB in the background with a Redis port (6379, or 6380 if Redis still holds 6379). `ssdiskdb server add my-app` creates the server ID and API key your application signs in with.
3. `npx ssdiskdb migrate redis --source … --target … --verify` copies the data with its TTLs and checks it.
4. Change the URL in your application.

The [migration guide](/guides/migrate-from-redis/) covers each step.

## Example {#example}

```js
import { createClient } from "redis";

// Before: redis://localhost:6379
const redis = createClient({ url: "redis://my-app:<api-key>@localhost:6380" });
await redis.connect();
await redis.set("session:1", JSON.stringify({ userId: 7 }), { EX: 1800 });
```

The same address works in Python:

```python
import redis
r = redis.Redis.from_url("redis://my-app:<api-key>@localhost:6380", decode_responses=True)
r.get("session:1")
```

## Related documentation {#related}

- [Redis compatibility](/resp/)
- [Migrate from Redis](/guides/migrate-from-redis/)
- [API reference](/api/), with the Redis equivalent of every operation
- [Limitations](/architecture/limitations/)
