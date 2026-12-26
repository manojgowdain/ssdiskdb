---
title: "Rate limiting: JavaScript API"
description: "The rate limiting methods of the SSDiskDB client for JavaScript and TypeScript: rateLimit, each with an example and its real answer."
keywords: ["SSDiskDB rateLimit JavaScript"]
slug: /api/rate-limiting/
sidebar_label: "Rate limiting"
sidebar_position: 10
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

One call counts a request and says whether it is allowed, how many are left and when to retry. The bucket refills smoothly, so there are no bursts at window edges.

`db` is a [connected client](/api/client/). For a complete program, see [Rate limiting](/how-to/nodejs/rate-limit-requests/).

## rateLimit {#rateLimit}

`rateLimit(key, options)`

Counts a request against a token-bucket limit and says whether it is allowed. options: { limit, period (ms), burst?, cost? }.

**Answers:** { allowed, limit, remaining, retryAfter, resetAfter }; times in ms.

```js
await db.rateLimit("api:user:1", { limit: 100, period: 60000 });
```

```js title="Answer"
{ allowed: true, limit: 100, remaining: 99, retryAfter: 0, resetAfter: 600 }
```
