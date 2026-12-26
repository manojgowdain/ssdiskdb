---
title: "SSDiskDB for Bun"
description: "Use SSDiskDB from Bun: add the npm package, run a TypeScript program without a build step, or use Bun's built-in Redis client instead."
keywords: ["SSDiskDB Bun", "Bun key-value database", "Bun persistent cache", "Bun RedisClient"]
slug: /bun/
sidebar_label: "Bun"
sidebar_position: 4
---

```bash
bun add @manojgowdain/ssdiskdb
```

You also need a [running server](/install/#server).

## First program {#first}

```ts title="app.ts"
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL!);

await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 });
console.log((await db.get("user:1")).name); // Asha
await db.close();
```

```bash
SSDISKDB_URL='ssdiskdb://<api-key>@localhost:8972/my-app' bun app.ts
```

Every example on this site uses the same client, so it is the same code in Bun.

## Bun's own Redis client {#redis}

It works with SSDiskDB's Redis port and sees the same keys:

```ts
import { RedisClient } from "bun";

const redis = new RedisClient("redis://my-app:<api-key>@localhost:6379");
await redis.set("greeting", "hello");
```

## Not in Bun {#limits}

The [embedded database of 0.5](/embedded/) needs Node.js.
