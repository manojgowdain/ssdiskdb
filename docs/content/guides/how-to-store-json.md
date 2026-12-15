---
title: "How to Store JSON Objects in SSDiskDB"
description: "Store JavaScript objects in SSDiskDB as JSON values or documents, update nested fields with dotted paths, and pick between JSON values, hashes and documents."
keywords: ["store JSON in SSDiskDB","SSDiskDB JSON document example","Node.js persistent JSON storage","jsonset jsonget","how to store a JSON document in LevelDB","read a nested JSON path in SSDiskDB"]
slug: /guides/how-to-store-json/
sidebar_position: 8
---

There are two useful JSON patterns in SSDiskDB: store an object with the ordinary String `set` API, or use `jsonset` and `jsonget` for whole documents and simple paths.

## How it works {#how-it-works}

Use String methods when the application reads and writes the complete value. Use JSON-family methods when simple dot-path access helps. Both approaches persist through the local LevelDB-backed client.

## Example {#example}

```js
await db.jsonset("user:42", {
  profile: { name: "Mina", active: true },
});
const active = await db.jsonget("user:42", "$.profile.active");
```

## Update nested fields {#paths}

```js
await db.jsonset("user:42", false, "$.profile.active");    // dotted path
await db.jsonset("order:7", { items: [{ sku: "A1", qty: 1 }] });
await db.jsonset("order:7", 2, "$.items.0.qty");            // array index as a segment
```

Bracket syntax (`$.items[0]`) is not supported. For records with independently updated fields, a [hash](/features/hashes/) may fit better; see [JSON values, hashes or documents](/blog/json-documents-vs-hashes/).

## Limitations and trade-offs {#limitations}

JSON path support is intentionally simple and is not RedisJSON syntax, an indexing engine, or a schema validator. The local client, HTTP RPC and gRPC expose these methods; RESP does not. Paths that use `__proto__`, `constructor` or `prototype` are refused.

## Frequently asked questions {#faq}

### Should I use `set` or `jsonset` for objects? {#faq-1}

Use `set` for whole-value reads/writes; use JSON methods when the supported simple path operations are useful.

### Does SSDiskDB support RedisJSON? {#faq-2}

No. It has a smaller JSON API and does not claim module compatibility.

## Related documentation {#related}

- [JSON Documents in SSDiskDB](/features/json/)
- [String Key-Value API in SSDiskDB](/features/strings/)
- [SSDiskDB HTTP API](/rest-api/)
