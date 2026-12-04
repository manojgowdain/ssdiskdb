---
title: "JSON Documents in SSDiskDB"
description: "Store JSON-compatible documents and read or update simple paths with SSDiskDB's jsonset, jsonget, and jsondel methods, with examples."
keywords: ["SSDiskDB JSON API","Node.js JSON document storage","persistent JSON key-value store","jsonset jsonget","how to store JSON in SSDiskDB","update a JSON path in Node.js database"]
slug: /features/json/
sidebar_position: 13
---

The local and HTTP APIs provide `jsonset`, `jsonget`, and `jsondel` for JSON-compatible documents. A document is stored under a JSON-family key and supports whole-document operations plus simple dot paths.

## How it works {#how-it-works}

Write a complete document with the default `$` path. To read or update a simple nested property, supply a path such as `$.account.status`. The implementation traverses path segments in the JavaScript document.

## Example {#example}

```js
await db.jsonset("user:42", { account: { status: "active" } });
const status = await db.jsonget("user:42", "$.account.status");
await db.jsonset("user:42", "paused", "$.account.status");
```

## Limitations and trade-offs {#limitations}

This is not RedisJSON and does not implement its path language, indexing, or module behavior. Reads and updates operate on serialized whole documents. Paths are `$` or dot-separated own properties such as `$.account.status`; `__proto__`, `constructor` and `prototype` segments are refused. RESP does not expose these methods.

## Frequently asked questions {#faq}

### Does SSDiskDB support RedisJSON paths? {#faq-1}

No. It supports whole documents and simple dot paths, not RedisJSON syntax.

### Can I use JSON methods over gRPC? {#faq-2}

Yes, through the generic `Call` RPC, as well as locally and over HTTP RPC.

## Related documentation {#related}

- [How to Store JSON in SSDiskDB](/guides/how-to-store-json/)
- [String Key-Value API in SSDiskDB](/features/strings/)
- [SSDiskDB HTTP API](/rest-api/)
