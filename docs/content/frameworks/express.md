---
title: "Express Cache and Rate Limit with SSDiskDB"
description: "Cache Express responses on disk and limit requests with SSDiskDB: a complete app with middleware, cache clearing after a write and a clean stop."
keywords: ["Express cache middleware", "Express rate limit", "SSDiskDB Express"]
slug: /frameworks/express/
sidebar_label: "Express"
sidebar_position: 1
---

```bash
npm install express @manojgowdain/ssdiskdb
```

## The application {#app}

```js title="app.mjs"
import express from "express";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);
const app = express();

// At most 100 requests a minute for each address
app.use(async (req, res, next) => {
  const check = await db.rateLimit(`ip:${req.ip}`, { limit: 100, period: 60_000 });
  if (check.allowed) return next();
  res.set("Retry-After", String(Math.ceil(check.retryAfter / 1000)));
  res.status(429).send("Too many requests");
});

// Keeps the JSON answer of a route for a while
const cache = (key, ttl) => async (req, res, next) => {
  const hit = await db.get(key);
  if (hit !== undefined) return res.set("X-Cache", "HIT").json(hit);
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 200) db.set(key, body, { ttl }).catch(console.error);
    return json(body);
  };
  res.set("X-Cache", "MISS");
  next();
};

async function loadProducts() {
  // Stands in for your database
  await new Promise((resolve) => setTimeout(resolve, 200));
  return [{ id: 1, name: "Lamp" }];
}

app.get("/products", cache("products", 60_000), async (req, res) => {
  res.json(await loadProducts());
});

app.post("/products", async (req, res) => {
  // ... save the product, then forget the old list
  await db.del("products");
  res.status(201).end();
});

const server = app.listen(process.env.PORT ?? 3000);
process.once("SIGTERM", () => server.close(() => db.close()));
```

## Try it {#try}

```bash
node app.mjs
curl -i http://localhost:3000/products
```

The first answer has `X-Cache: MISS`, and the next ones have `HIT`.

## Rate limit {#rate-limit}

- `req.ip` is the address of your proxy when there is one. Set Express's `trust proxy` for your setup.
- For signed-in users, use the user's ID in the key.

## Keep in mind {#notes}

- Do not cache an answer that belongs to one user under a key that all users share.
- If SSDiskDB cannot be reached, these handlers throw and Express answers 500. Express 5 does this by itself; Express 4 needs `try` and `next(error)`.

More: [sessions](/how-to/nodejs/store-user-sessions/), [job queue](/how-to/nodejs/build-a-job-queue/).
