---
title: "Strings and Keys in SSDiskDB: Set, Get, Incr"
description: "The SSDiskDB string API: set with NX, XX and TTL options, get, append, counters, renames, key types and expiry commands that work across every data type."
keywords: ["SSDiskDB string API","Node.js key-value database","JavaScript persistent key value","LevelDB string records","store JSON value in SSDiskDB","set and get a persistent Node.js key"]
slug: /features/strings/
sidebar_position: 6
---

The String family is SSDiskDB's primary key-value interface. Values can be JSON-compatible JavaScript values or Node.js `Buffer` instances; the logical keys are persisted in the local LevelDB store.

## How it works {#how-it-works}

Open a client, call `set` and `get`, and close it when the application is finished. String APIs also include existence, deletion, expiry, bulk operations, and prefix scans; the scan API is preferable to collecting every key for large datasets.

## Example {#example}

```js
await db.set("profile:42", { name: "Ravi", active: true });
const profile = await db.get("profile:42");
const found = await db.exists("profile:42");
```

## Limitations and trade-offs {#limitations}

String key helpers such as `keys`, `dbsize`, and `type` are not a unified view of every advanced structure. Redis-inspired names do not imply Redis-compatible return values or error behavior.

## Frequently asked questions {#faq}

### Can String values contain objects? {#faq-1}

Yes. JSON-compatible values are serialized; Buffers are supported as binary values.

### How should a large keyspace be inspected? {#faq-2}

Use bounded `scan` or `streamScan` for String records, or `getAllKeysPage` for recognized storage types.

## Related documentation {#related}

- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [Batch Operations in SSDiskDB](/features/batch-operations/)
- [SSDiskDB API Reference](/api/)
