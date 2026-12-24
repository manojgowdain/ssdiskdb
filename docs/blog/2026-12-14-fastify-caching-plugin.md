---
slug: fastify-caching-plugin
title: "Using SSDiskDB with Fastify: Decorators, Hooks and Caching"
description: "Integrate SSDiskDB with Fastify: open it in a plugin, decorate the instance, close it in onClose, and cache route responses with onRequest and onSend hooks."
keywords: ["Fastify caching", "Fastify database plugin", "Node.js Fastify key-value store", "SSDiskDB Fastify", "persistent cache Fastify"]
tags: [nodejs, caching, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

Fastify's plugin system gives a database a natural home: open it when the app starts, expose it as `fastify.db`, and close it when the app closes. This article wires SSDiskDB into Fastify and adds a response cache using hooks.

<!-- truncate -->

## The problem {#problem}

Opening a database in a module and hoping it closes at exit leads to locked folders and lost writes in tests and restarts. Fastify's lifecycle hooks solve this if you use them.

## Implementation {#implementation}

```js
import Fastify from "fastify";
import fp from "fastify-plugin";
import SSDiskDB from "@manojgowdain/ssdiskdb";

const ssdiskdbPlugin = fp(async (fastify, options) => {
  const db = new SSDiskDB(options.path, { cache: { enabled: true, maxEntries: 20_000 } });
  await db.open();                               // fail fast if the folder is locked
  fastify.decorate("db", db);
  fastify.addHook("onClose", async () => db.close());
});

const app = Fastify({ logger: true });
await app.register(ssdiskdbPlugin, { path: "./data" });

// Response cache for GET routes that opt in with { config: { cacheTtl } }
app.addHook("onRequest", async (request, reply) => {
  const ttl = request.routeOptions.config?.cacheTtl;
  if (!ttl || request.method !== "GET") return;
  const hit = await app.db.get(`http:${request.url}`);
  if (hit !== undefined) return reply.header("x-cache", "HIT").type("application/json").send(hit); // returning the reply ends the request here
});
app.addHook("onSend", async (request, reply, payload) => {
  const ttl = request.routeOptions.config?.cacheTtl;
  if (ttl && request.method === "GET" && reply.statusCode === 200 && reply.getHeader("x-cache") !== "HIT") {
    await app.db.set(`http:${request.url}`, payload, { ttl });
  }
  return payload;
});

app.get("/api/stats", { config: { cacheTtl: 60_000 } }, async () => {
  return { users: await app.db.get("count:users") ?? 0 };
});

await app.listen({ port: 3000 });
```

`fastify-plugin` makes the decorator visible outside the plugin's scope; `app.close()` (for example in tests, or on `SIGTERM`) runs `onClose` and releases the database. The cached payload is the serialized JSON string Fastify was about to send.

The SSDiskDB calls themselves are the same as anywhere else; this runnable check shows what the hooks store and read:

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.open();
await db.set("http:/api/stats", JSON.stringify({ users: 3 }), { ttl: 60_000 });
console.log(await db.get("http:/api/stats"));
await db.close();
```

```text output
{"users":3}
```

## Use cases {#use-cases}

Caching JSON APIs, storing rate-limit counters per route, per-request idempotency keys, background job state.

## Advantages {#advantages}

A clean lifecycle (open on register, close on shutdown), one shared instance across routes, and a persistent cache with no extra service.

## Limitations and considerations {#limitations}

- Multiple Fastify processes (cluster mode, several containers) must share one SSDiskDB server instead of the same folder.
- Do not cache authenticated responses under shared keys.

## FAQ {#faq}

### Why `await db.open()` in the plugin?

`new SSDiskDB()` opens lazily; `open()` surfaces errors (such as a locked folder) at startup instead of on the first request.

### Can I use `connect()` instead?

Yes: `const db = await connect({ storagePath })`, or a gRPC URI for a shared server.

## Related {#related}

- [Express.js caching middleware](/blog/express-caching-middleware/)
- [Persistent caching in Node.js](/blog/nodejs-persistent-caching/)
- [Start an SSDiskDB server](/blog/start-ssdiskdb-server/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
