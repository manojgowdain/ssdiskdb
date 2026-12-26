---
title: "Rate Limit Requests in Node.js"
description: "Limit requests per user or IP address in Node.js with the built-in SSDiskDB rate limiter, and answer 429 with the right Retry-After."
keywords: ["rate limiting Node.js", "API rate limit JavaScript", "token bucket Node.js"]
slug: /how-to/nodejs/rate-limit-requests/
sidebar_label: "Rate limiting"
sidebar_position: 5
---

One call counts a request and says whether it is allowed. All your servers share the limit.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

for (let request = 1; request <= 4; request++) {
  // 3 requests a minute for this user
  const check = await db.rateLimit("api:asha", { limit: 3, period: 60_000 });
  console.log(check.allowed
    ? `request ${request}: allowed, ${check.remaining} left`
    : `request ${request}: refused, wait ${Math.ceil(check.retryAfter / 1000)} s`);
}

await db.close();
```

```text output
request 1: allowed, 2 left
request 2: allowed, 1 left
request 3: allowed, 0 left
request 4: refused, wait 20 s
```

## How it works {#how}

1. The key says who is limited: a user, an IP address or an API key.
2. With 3 requests a minute, one comes back every 20 seconds.
3. Checking and counting are one step, so two servers cannot both take the last request.

In an HTTP server, answer a refused request with status `429` and `Retry-After` in seconds. The [Express](/frameworks/express/#rate-limit) page has the code.

## Methods used {#methods}

[`rateLimit`](/api/rate-limiting/#rateLimit)
