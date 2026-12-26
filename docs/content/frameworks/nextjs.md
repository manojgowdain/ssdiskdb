---
title: "Use SSDiskDB with Next.js"
description: "Use SSDiskDB in the Next.js App Router: one shared connection that survives hot reloads, a cached route handler and a server component."
keywords: ["Next.js SSDiskDB", "Next.js cache database", "Next.js key-value store"]
slug: /frameworks/nextjs/
sidebar_label: "Next.js"
sidebar_position: 3
---

For the App Router, with `next dev`, `next start` or a Docker image.

```bash
npm install @manojgowdain/ssdiskdb
```

## 1. The address {#env}

```bash title=".env.local"
SSDISKDB_URL=ssdiskdb://<api-key>@localhost:8972/my-app
```

Do not start its name with `NEXT_PUBLIC_`, because that would put your API key into the browser.

## 2. One connection {#connection}

```ts title="lib/db.ts"
import { connect, type SSDiskDBClient } from "@manojgowdain/ssdiskdb";

const shared = globalThis as { ssdiskdb?: Promise<SSDiskDBClient> };

/** The shared connection. It is opened by the first request. */
export function getDb(): Promise<SSDiskDBClient> {
  return (shared.ssdiskdb ??= connect(process.env.SSDISKDB_URL!).catch((error) => {
    shared.ssdiskdb = undefined; // try again next time
    throw error;
  }));
}
```

It opens on the first request, so `next build` does not need a server. `globalThis` keeps it when `next dev` reloads your code.

## 3. A cached route {#route}

```ts title="app/api/products/route.ts"
import { getDb } from "../../../lib/db";

async function loadProducts() {
  // Stands in for your database
  await new Promise((resolve) => setTimeout(resolve, 200));
  return [{ id: 1, name: "Lamp" }];
}

export async function GET() {
  const db = await getDb();
  const hit = await db.get("products");
  if (hit !== undefined) return Response.json(hit, { headers: { "x-cache": "HIT" } });

  const products = await loadProducts();
  await db.set("products", products, { ttl: 60_000 });
  return Response.json(products, { headers: { "x-cache": "MISS" } });
}
```

## 4. A page {#page}

```tsx title="app/page.tsx"
import { connection } from "next/server";
import { getDb } from "../lib/db";

export default async function Page() {
  await connection(); // run for every request, not during the build
  const db = await getDb();
  return <p>Visits: {await db.incr("visits")}</p>;
}
```

## Keep in mind {#notes}

- Use it only in code that runs on the server: route handlers, server components and server actions. Not in files with `"use client"`.
- Routes must run on the Node.js runtime, which is the default. The Edge runtime has no gRPC.
- On a serverless platform your function must be able to reach your server. If only web traffic gets out, use [HTTPS](/connect/#http).
