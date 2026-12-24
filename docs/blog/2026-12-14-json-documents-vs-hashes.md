---
slug: json-documents-vs-hashes
title: "JSON Values vs Hashes vs JSON Documents"
description: "Three ways to store JavaScript objects in SSDiskDB: plain JSON values, hashes with one record per field, and JSON documents with dotted path updates. Which one?"
keywords: ["store JSON in Node.js database", "hash vs JSON key-value", "JSON document store Node.js", "update nested JSON field", "store objects key-value database"]
tags: [data-structures, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

Most data in a Node.js app is objects. SSDiskDB offers three ways to store them, and the right one depends on how you update and read them.

<!-- truncate -->

## The three options {#how}

| | Plain value (`set`) | Hash (`hset`/`hmset`) | JSON document (`jsonset`) |
| --- | --- | --- | --- |
| Storage | One record, whole object | One record per field | One record, whole document |
| Update one field | Rewrite whole object | Write one field | Path update (rewrites the document) |
| Nested data | Yes | Values can be objects, one level of fields | Yes, with dotted paths such as `$.a.b` or `$.items.0` |
| Per-field TTL | No | Yes | No |
| Atomic multi-field update | Whole write | `hmset`, `atomic()` | One path per call |

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");

// 1. Plain value: read and written whole
await db.set("settings:1", { theme: "dark", lang: "en" });
console.log((await db.get("settings:1")).theme);

// 2. Hash: fields are independent records
await db.hmset("profile:1", { name: "Ada", visits: 0 });
await db.hincrby("profile:1", "visits", 1);
console.log(await db.hmget("profile:1", ["name", "visits"]));

// 3. JSON document: update nested paths
await db.jsonset("order:1", { customer: { name: "Ada" }, items: [{ sku: "A1", qty: 1 }] });
await db.jsonset("order:1", 2, "$.items.0.qty");      // dotted path: array index 0
console.log(await db.jsonget("order:1", "$.items.0"));
await db.close();
```

```text output
dark
[ 'Ada', 1 ]
{ sku: 'A1', qty: 2 }
```

## How to choose {#choose}

- **Plain value** for objects you always read and write whole (settings, cached API responses).
- **Hash** for records with independently updated fields, counters, or fields with different lifetimes (user profiles, sessions with a short-lived CSRF token).
- **JSON document** for nested structures where you update deep paths but read the whole thing.

## Limitations and considerations {#limitations}

- Paths are dotted (`$.customer.name`, `$.items.0.qty`). Bracket syntax such as `$.items[0]` is **not** supported and is read as a literal key named `items[0]`; this is not full JSONPath.
- Very large documents are rewritten on every update; split them.

## FAQ {#faq}

### Can I store `Date` objects?

Store `date.toISOString()` and convert back; values are JSON.

### Which one is fastest to read?

A plain value is one read. `hgetall` reads one record per field, which is fine for tens of fields.

## Related {#related}

- [Hashes documentation](/features/hashes/)
- [JSON documentation](/features/json/)
- [How to store JSON](/guides/how-to-store-json/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
