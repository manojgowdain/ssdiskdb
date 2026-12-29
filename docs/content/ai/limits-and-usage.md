---
title: "LLM Rate Limits, Token Quotas and Prompt Versions"
description: "Control AI costs in Node.js with SSDiskDB: limit tokens a minute, count usage once for each request, stop at a quota and roll prompts back."
keywords: ["LLM rate limit Node.js","token usage tracking","LLM quota JavaScript","prompt versioning"]
slug: /ai/limits-and-usage/
sidebar_label: "Limits and usage"
sidebar_position: 5
---

Three small things that keep an AI feature under control: a limit, a count and a way back.

## Limit tokens a minute {#limit}

`cost` says how much a request takes from the limit. Needs a 1.0 server.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

async function allow(userId, estimatedTokens) {
  const check = await db.rateLimit(`ai:limit:${userId}:tokens`, { limit: 10_000, period: 60_000, cost: estimatedTokens });
  if (check.allowed) return "ok";
  return check.retryAfter === -1 ? "413: can never fit" : "429: try again later";
}

console.log(await allow("asha", 6_000));
console.log(await allow("asha", 6_000));
console.log(await allow("asha", 50_000));
await db.close();
```

```text output
ok
429: try again later
413: can never fit
```

`retryAfter` is in milliseconds, and the `Retry-After` header is in seconds: send `Math.ceil(check.retryAfter / 1000)`.

## Count tokens once {#usage}

`atomic` adds to the counters only if this request was not counted before. A report that is sent twice does no harm.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

async function record(userId, month, requestId, { input, output }) {
  const usage = `ai:usage:${userId}:${month}`, seen = `ai:usage:seen:${requestId}`;
  await db.atomic({
    checks: [{ key: seen, exists: false }],
    operations: [
      { type: "set", key: seen, value: 1, ttl: 24 * 3600 * 1000 },
      { type: "hincrby", key: usage, field: "input", by: input },
      { type: "hincrby", key: usage, field: "output", by: output }
    ]
  });
}

await record("asha", "2027-01", "req-1", { input: 1200, output: 300 });
await record("asha", "2027-01", "req-1", { input: 1200, output: 300 });
const { input, output } = await db.hgetall("ai:usage:asha:2027-01");
console.log({ input, output });
await db.close();
```

```text output
{ input: 1200, output: 300 }
```

The month is in the key, so a new month starts at zero. Compare the sum with the user's quota before you call the model.

## Roll a prompt back {#prompts}

Never change a published prompt. Add a version, and move the pointer.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

async function publish(id, text) {
  const version = await db.incr(`ai:prompt:${id}:latest`);
  await db.set(`ai:prompt:${id}:v:${version}`, text, { nx: true });
  await db.set(`ai:prompt:${id}:version`, version);
}
const live = async (id) => db.get(`ai:prompt:${id}:v:${await db.get(`ai:prompt:${id}:version`)}`);

await publish("support", "You help customers.");
await publish("support", "You help customers. Be brief.");
console.log(await live("support"));
await db.set("ai:prompt:support:version", 1); // roll back
console.log(await live("support"));
await db.close();
```

```text output
You help customers. Be brief.
You help customers.
```

Save the prompt version with every answer. More: [token usage](https://ssdiskdb.manojgowda.in/docs/ai/infrastructure/token-usage/), [inference queues](https://ssdiskdb.manojgowda.in/docs/ai/infrastructure/inference-queues/) and [human feedback](https://ssdiskdb.manojgowda.in/docs/ai/infrastructure/human-feedback/).

## Methods used {#methods}

[`rateLimit`](/api/rate-limiting/#rateLimit), [`atomic`](/api/transactions/#atomic), [`hgetall`](/api/hashes/#hgetall), [`incr`](/api/counters/#incr)
