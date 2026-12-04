---
title: "How to Store JSON in SSDiskDB"
description: "Write and read JSON-compatible values in SSDiskDB, use simple document paths with JSON methods, and avoid assuming RedisJSON compatibility."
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
