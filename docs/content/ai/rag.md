---
title: "RAG Caching and Chunk Storage in Node.js"
description: "Speed up RAG in Node.js with SSDiskDB: store chunk texts beside your vector database, embed each text once and cache searches with safe invalidation."
keywords: ["RAG Node.js","RAG caching database","embedding cache JavaScript","vector database cache"]
slug: /ai/rag/
sidebar_label: "RAG"
sidebar_position: 4
---

The vector database **finds** chunks. SSDiskDB stores their text, and remembers embeddings and searches, so you do not pay for them again.

```mermaid
flowchart TD
    Q[Question] --> C{Search cached?}
    C -->|no| E[Embed] --> V[(Vector database)] --> I[Chunk IDs]
    C -->|yes| I
    I --> T[(SSDiskDB: texts)]
    T --> L[LLM] --> A[Answer]
```

`embed` and `vectors` stand in for your embedding model and your vector database.

```js runnable
import { createHash } from "node:crypto";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);
const sha = (text) => createHash("sha256").update(text).digest("hex");
let embedded = 0, searches = 0;

async function embed(text) {
  embedded++;
  return ["ssd", "ram"].map((word) => Number(text.toLowerCase().includes(word)));
}
const vectors = new Map();
async function search([ssd, ram]) {
  searches++;
  const score = ([a, b]) => a * ssd + b * ram;
  return [...vectors.keys()].sort((x, y) => score(vectors.get(y)) - score(vectors.get(x))).slice(0, 1);
}

async function embedding(text) {
  const key = `ai:cache:embedding:words-v1:${sha(text)}`;
  let vector = await db.get(key);
  if (vector === undefined) await db.set(key, vector = await embed(text));
  return vector;
}

async function addDocument(id, chunks) {
  await db.hmset(`ai:rag:${id}:chunks`, Object.fromEntries(chunks.map((text, i) => [String(i), text])));
  for (const [i, text] of chunks.entries()) vectors.set(`${id}#${i}`, await embedding(text));
  await db.incr("ai:rag:index:docs:version"); // older searches are now out of use
}

async function find(question) {
  const version = (await db.get("ai:rag:index:docs:version")) ?? 0;
  const key = `ai:cache:retrieval:docs:${version}:${sha(question.toLowerCase().trim())}`;
  let ids = await db.get(key);
  if (ids === undefined) {
    ids = await search(await embedding(question));
    await db.set(key, ids, { ttl: 6 * 3600 * 1000 });
  }
  const texts = await Promise.all(ids.map((id) => db.hget(`ai:rag:${id.split("#")[0]}:chunks`, id.split("#")[1])));
  return texts.filter((text) => text !== undefined);
}

await addDocument("a.md", ["An SSD keeps data without power.", "RAM forgets."]);
console.log((await find("What is an SSD?"))[0]);
console.log((await find("what is an SSD? "))[0]);
console.log("searches:", searches);

await addDocument("b.md", ["Tape is slow."]);
await find("What is an SSD?");
console.log("after a new document:", searches, "| texts embedded:", embedded);
await db.close();
```

```text output
An SSD keeps data without power.
An SSD keeps data without power.
searches: 1
after a new document: 2 | texts embedded: 4
```

## How it works {#how}

1. **Adding a document increases a version** that is part of every search key. Old results are never used again.
2. **The question is embedded once**, also when the search runs again.
3. **Only IDs are cached, not texts.** A deleted chunk disappears from answers at once.

## Limits {#limits}

- SSDiskDB has no similarity search. It cannot replace the vector database.
- Put the user's permissions into the search **and** its key, or one user sees the results of another.
- For many texts, use `mget` and `mset`, with at most 1,000 keys in one call.

More: [document processing state](https://ssdiskdb.manojgowda.in/docs/ai/rag/document-processing/) and the [RAG tutorial](https://ssdiskdb.manojgowda.in/docs/ai/examples/rag-application/).

## Methods used {#methods}

[`hmset`](/api/hashes/#hmset), [`hget`](/api/hashes/#hget), [`incr`](/api/counters/#incr), [`get`](/api/strings/#get), [`set`](/api/strings/#set)
