---
title: "Cache LLM Responses and Embeddings in Node.js"
description: "Cache LLM answers, embeddings and tool results in Node.js with SSDiskDB: one helper that hashes the request, stores the result and fills a miss once."
keywords: ["LLM cache Node.js","cache OpenAI responses JavaScript","embedding cache","LLM cache database"]
slug: /ai/caching/
sidebar_label: "LLM caching"
sidebar_position: 2
---

Equal requests should cost you once. One helper covers answers, embeddings and read-only tools.

```mermaid
flowchart TD
    R[Request] --> H[Hash of everything that changes the answer]
    H --> G{In SSDiskDB?}
    G -->|yes| A[Stored result]
    G -->|no| K[Lock, then call the model once]
    K --> S[(Store with an expiry)] --> A
```

```js runnable
import { createHash } from "node:crypto";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

async function cachedCall(kind, request, ttl, call) {
  const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const key = `ai:cache:${kind}:${hash}`;
  const hit = await db.get(key);
  if (hit !== undefined) return hit;
  return db.withLock(`fill:${hash}`, async () => {
    const filled = await db.get(key); // someone else may have filled it while we waited
    if (filled !== undefined) return filled;
    const result = await call();
    await db.set(key, result, { ttl });
    return result;
  }, { wait: 60_000 });
}

let calls = 0;
const complete = (model, prompt) =>
  cachedCall("llm", [model, prompt], 24 * 3600 * 1000, async () => {
    calls++; // your model call
    return { text: `Answer to: ${prompt}` };
  });

// Five equal requests at the same moment
const answers = await Promise.all(Array.from({ length: 5 }, () => complete("my-model-v1", "What is a heap?")));
console.log(answers[4].text);
console.log("model calls:", calls);

await complete("my-model-v2", "What is a heap?");
console.log("with a new model:", calls);
await db.close();
```

```text output
Answer to: What is a heap?
model calls: 1
with a new model: 2
```

## What belongs in the key {#key}

Everything that changes the answer: the exact model, the system prompt, tools, temperature, and the user or tenant if the answer is personal. Pass an **array**, not an object: the order of an object's keys can differ, and with it the hash.

## How long to keep it {#ttl}

| Result | Expiry |
| --- | --- |
| Summary or translation of a fixed text | weeks |
| Embedding | long: it never becomes wrong |
| Web search | an hour |
| Mail, payment, anything that **acts** | never cache |

## Limits {#limits}

- Only equal requests hit. There is no cache by meaning.
- `withLock` needs a 1.0 server. Without it, equal requests at the same moment each call the model.
- If SSDiskDB cannot be reached, catch the error and call the model.
- Embeddings take much less space as bytes: `Buffer.from(new Float32Array(vector).buffer)`. See [embedding caching](https://ssdiskdb.manojgowda.in/docs/ai/caching/embeddings/).

## Methods used {#methods}

[`get`](/api/strings/#get), [`set`](/api/strings/#set), [`withLock`](/api/locks/#withLock)
