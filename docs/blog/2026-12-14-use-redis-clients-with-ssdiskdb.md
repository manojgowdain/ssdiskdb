---
slug: use-redis-clients-with-ssdiskdb
title: "Use Your Redis Client with SSDiskDB (node-redis Example)"
description: "Point a node-redis client at SSDiskDB's Redis protocol port, see which commands work, read the same data from the native API, and find unsupported commands."
keywords: ["Redis replacement for Node.js", "node-redis compatible database", "Redis protocol compatible database", "Redis protocol server Node.js", "use Redis client with SSDiskDB"]
tags: [redis, tutorial, nodejs]
authors: [ssdiskdb]
date: 2026-12-14
---

If your Node.js application already talks to Redis through node-redis, you can try SSDiskDB without rewriting it: start SSDiskDB's Redis protocol listener and change the connection URL. This article shows that switch end to end, including how to find the commands that are not supported.

<!-- truncate -->

## The problem {#problem}

Rewriting every data access to try a new database is expensive. Being able to swap the endpoint first, and migrate code later, makes evaluation cheap.

## How it works {#how}

SSDiskDB's Redis listener translates Redis commands into native SSDiskDB operations on the same storage. It speaks RESP2 and RESP3, and covers strings, keys and expiry, `SCAN`, hashes, lists, sets, sorted sets, streams, geospatial commands, `WATCH`/`MULTI`/`EXEC`, publish and subscribe, and blocking commands such as `BLPOP`.

## Implementation {#implementation}

```js runnable
import { createClient } from "redis";
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
const address = await db.startRespServer({ host: "127.0.0.1", port: 0 }); // any free port
const redis = createClient({ url: `redis://${address}`, RESP: 2 });
await redis.connect();

await redis.set("user:1", "Manoj", { EX: 3600 });
await redis.hSet("user:1:profile", { plan: "pro" });
await redis.zAdd("scores", [{ score: 10, value: "manoj" }]);

console.log(await redis.get("user:1"));
console.log(await db.hget("user:1:profile", "plan"));     // same data, native API
console.log(await redis.zRange("scores", 0, -1));

await redis.sendCommand(["OBJECT", "ENCODING", "user:1"]).catch((error) => console.log(error.message));
console.log((await db.stats()).unsupportedCommands);

await redis.quit();
await db.close();
```

```text output
Manoj
pro
[ 'manoj' ]
ERR unknown command 'OBJECT'
{ OBJECT: 1 }
```

In a real deployment, run SSDiskDB as a service (`ssdiskdb service install`, which opens port 6379, or 6380 while Redis holds 6379) or start it with `npx ssdiskdb start --resp-port 6379`. Sign in as your app with `redis://my-app:<api-key>@localhost:6379`, where `my-app` is the server ID from `ssdiskdb server add my-app`; the dashboard's Connect page shows the exact URL. Without a username and key, a client lands in the main keyspace shared by everything on the server.

## Finding unsupported commands before you switch {#check}

Against your current Redis:

```bash
npx ssdiskdb migrate commands --source redis://localhost:6379
```

It reads Redis's own command statistics and marks every command SSDiskDB does not implement. Then copy the data with `npx ssdiskdb migrate redis`; see the [migration guide](/guides/migrate-from-redis/).

## Advantages {#advantages}

Evaluate with zero code changes for supported commands, keep the same data accessible from the native API, and migrate code gradually.

## Limitations and considerations {#limitations}

- Not supported: Lua scripts, stream consumer groups, cluster, modules, databases other than 0. Libraries built on Lua, such as BullMQ, do not work.
- Tested with node-redis, ioredis and redis-py; test other clients with your own suite.
- [Redis compatibility](/resp/) lists every command and difference.

## Performance considerations {#performance}

Each command is a TCP round trip, as with Redis. For the lowest latency, move hot paths to the embedded native API.

## FAQ {#faq}

### Do I need to change my keys?

No. Keys and values are stored as sent; binary values are kept byte for byte.

### Can I mix native and Redis access?

Yes, both reach the same storage engine.

## Related {#related}

- [Redis compatibility](/resp/)
- [Migrate from Redis](/guides/migrate-from-redis/)
- [SSDiskDB vs Redis](/blog/ssdiskdb-vs-redis/)
- [Redis alternative](/redis-alternative/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
