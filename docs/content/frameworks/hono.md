---
title: "Hono Cache Middleware with SSDiskDB"
description: "Use SSDiskDB in Hono on Node.js, Bun or Deno: a small cache middleware for JSON routes, a counter and a clean stop, in one complete app."
keywords: ["Hono cache middleware", "Hono SSDiskDB", "Hono database"]
slug: /frameworks/hono/
sidebar_label: "Hono"
sidebar_position: 5
---

```bash
npm install hono @hono/node-server @manojgowdain/ssdiskdb
```

## The application {#app}

```js title="app.mjs"
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);
const app = new Hono();

// Keeps the JSON answer of a route for a while
const cache = (ttl) => async (c, next) => {
  const key = `http:${c.req.path}`;
  const hit = await db.get(key);
  if (hit !== undefined) return c.json(hit, 200, { "x-cache": "HIT" });
  await next();
  if (c.res.status === 200) await db.set(key, await c.res.clone().json(), { ttl });
};

async function loadProducts() {
  // Stands in for your database
  await new Promise((resolve) => setTimeout(resolve, 200));
  return [{ id: 1, name: "Lamp" }];
}

app.get("/products", cache(60_000), async (c) => c.json(await loadProducts()));
app.post("/visits", async (c) => c.json({ visits: await db.incr("visits") }));

const server = serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });
process.once("SIGTERM", () => server.close(() => db.close()));
```

## Bun and Deno {#runtimes}

Leave out `@hono/node-server`, and replace the last two lines:

```js
// Bun
export default { fetch: app.fetch, port: 3000 };

// Deno
Deno.serve({ port: 3000 }, app.fetch);
```

## Keep in mind {#notes}

- The key is the path, without the query. Use `c.req.url` when the query changes the answer.
- On an edge platform without TCP connections, use [HTTPS](/connect/#http).
