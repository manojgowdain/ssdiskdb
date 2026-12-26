---
title: "Use SSDiskDB with JavaScript Frameworks"
description: "Add SSDiskDB to Express, Fastify, Next.js, NestJS or Hono: one shared connection, cached answers, rate limits and a clean stop, in small complete apps."
keywords: ["SSDiskDB Express", "SSDiskDB Next.js", "SSDiskDB NestJS"]
slug: /frameworks/
sidebar_label: "All frameworks"
sidebar_position: 0
---

Each page is a small complete application. All of them were started and called with SSDiskDB 1.0.

| Framework | What the page builds |
| --- | --- |
| [Express](/frameworks/express/) | a cached route and a rate limit |
| [Fastify](/frameworks/fastify/) | a plugin that adds `app.db` |
| [Next.js](/frameworks/nextjs/) | a cached route handler and a server component |
| [NestJS](/frameworks/nestjs/) | a module you can inject everywhere |
| [Hono](/frameworks/hono/) | cache middleware |

## The same three rules everywhere {#rules}

1. **Connect once**, when the application starts, and share the connection. Do not connect for every request.
2. **Keep the address on the server**, in `SSDISKDB_URL`. It contains your API key, so it must never reach the browser.
3. **Close it** when the application stops.

Your framework is not here? Do the same: [connect](/connect/) once, then call `db` where you need it.
