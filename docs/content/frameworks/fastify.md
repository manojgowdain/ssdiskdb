---
title: "Fastify Plugin for SSDiskDB"
description: "Use SSDiskDB in Fastify: a plugin that connects at start, adds app.db, caches the routes you choose and closes when the app stops."
keywords: ["Fastify SSDiskDB", "Fastify cache plugin", "Fastify key-value database"]
slug: /frameworks/fastify/
sidebar_label: "Fastify"
sidebar_position: 2
---

```bash
npm install fastify fastify-plugin @manojgowdain/ssdiskdb
```

## The plugin {#plugin}

```js title="ssdiskdb.mjs"
import plugin from "fastify-plugin";
import { connect } from "@manojgowdain/ssdiskdb";

export default plugin(async (app, { url }) => {
  const db = await connect(url); // the app does not start without the server
  app.decorate("db", db);
  app.addHook("onClose", () => db.close());

  // Routes with { config: { cache: milliseconds } } are cached
  app.addHook("preHandler", async (request, reply) => {
    if (!request.routeOptions.config.cache) return;
    const hit = await db.get(`http:${request.url}`);
    if (hit === undefined) return;
    reply.header("x-cache", "HIT").type("application/json").send(hit);
    return reply;
  });
  app.addHook("onSend", async (request, reply, payload) => {
    const ttl = request.routeOptions.config.cache;
    if (ttl && reply.statusCode === 200 && !reply.hasHeader("x-cache")) {
      await db.set(`http:${request.url}`, payload, { ttl });
    }
    return payload;
  });
});
```

## The application {#app}

```js title="app.mjs"
import Fastify from "fastify";
import ssdiskdb from "./ssdiskdb.mjs";

const app = Fastify({ logger: true });
await app.register(ssdiskdb, { url: process.env.SSDISKDB_URL });

async function loadProducts() {
  // Stands in for your database
  await new Promise((resolve) => setTimeout(resolve, 200));
  return [{ id: 1, name: "Lamp" }];
}

app.get("/products", { config: { cache: 60_000 } }, () => loadProducts());
app.post("/visits", async () => ({ visits: await app.db.incr("visits") }));

await app.listen({ port: Number(process.env.PORT ?? 3000) });
process.once("SIGTERM", () => app.close());
```

## How it works {#how}

- `fastify-plugin` makes `app.db` available in the whole application.
- `preHandler` runs after your authentication hooks (`onRequest`), so a cached answer does not skip them.
- `app.close()` runs `onClose`, which closes the connection. This also works in tests.

Cache only routes that answer everyone the same.

## TypeScript {#typescript}

```ts
import type { SSDiskDBClient } from "@manojgowdain/ssdiskdb";

declare module "fastify" {
  interface FastifyInstance { db: SSDiskDBClient }
  interface FastifyContextConfig { cache?: number }
}
```
