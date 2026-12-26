---
title: "Strings: JavaScript API"
description: "The strings methods of the SSDiskDB client for JavaScript and TypeScript: get, set, setnx, getset and more, each with an example and its real answer."
keywords: ["SSDiskDB get JavaScript","SSDiskDB set JavaScript","SSDiskDB setnx JavaScript","SSDiskDB getset JavaScript"]
slug: /api/strings/
sidebar_label: "Strings"
sidebar_position: 2
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A string key holds one value: text, a number, any other JSON value, or raw bytes.

`db` is a [connected client](/api/client/). For a complete program, see [Cache a database query](/examples/cache/).

## get {#get}

`get(key)`

Reads a string key.

**Answers:** The value, or undefined if there is none.

```js
await db.get("user:1");
```

```js title="Answer"
{ name: 'Asha' }
```

## set {#set}

`set(key, value, options?)`

Writes a string key. Options: ttl (milliseconds), nx (only if missing), xx (only if present), keepTtl, get (answer the previous value). Without ttl or keepTtl the key no longer expires.

**Answers:** 1, or 0 when nx or xx stopped the write; with get, the previous value.

```js
await db.set("user:1", { name: "Asha" }, { ttl: 60000 });
```

```js title="Answer"
1
```

## setnx {#setnx}

`setnx(key, value, options?)`

Writes a string key only if it does not exist.

**Answers:** 1 if written, otherwise 0.

```js
await db.setnx("lock:1", "worker-a", { ttl: 30000 });
```

```js title="Answer"
1
```

## getset {#getset}

`getset(key, value, options?)`

Writes a string key and answers what it held before.

**Answers:** The previous value, or undefined if there is none.

```js
await db.getset("status", "closed");
```

```js title="Answer"
'open'
```

## append {#append}

`append(key, suffix)`

Adds text to the end of a string, creating it if needed.

**Answers:** The new length.

```js
await db.append("log", ", stopped");
```

```js title="Answer"
16
```

## strlen {#strlen}

`strlen(key)`

Measures a string value.

**Answers:** The length, 0 for a missing key.

```js
await db.strlen("log");
```

```js title="Answer"
7
```

## mget {#mget}

`mget(keys)`

Reads several string keys at once.

**Answers:** An array in the same order, with undefined for missing keys.

```js
await db.mget(["a", "b", "missing"]);
```

```js title="Answer"
[ 1, 2, undefined ]
```

## mset {#mset}

`mset(entries)`

Writes several string keys in one atomic batch. Each entry is [key, value] or { key, value, ttl }.

**Answers:** The number of keys written.

```js
await db.mset([["a", 1], { key: "b", value: 2, ttl: 60000 }]);
```

```js title="Answer"
2
```

## msetnx {#msetnx}

`msetnx(entries)`

Writes several string keys only if none of them exists.

**Answers:** The number written, or 0.

```js
await db.msetnx([["a", 1], ["b", 2]]);
```

```js title="Answer"
2
```

## mdelete {#mdelete}

`mdelete(keys)`

Deletes several string keys in one atomic batch.

**Answers:** The number of keys in the request.

```js
await db.mdelete(["a", "b"]);
```

```js title="Answer"
2
```

## batch {#batch}

`batch(operations)`

Applies { type: "set", key, value, ttl } and { type: "delete", key } operations on string keys in one atomic batch.

**Answers:** The number of keys changed.

```js
await db.batch([{ type: "set", key: "final", value: 1 }, { type: "delete", key: "draft" }]);
```

```js title="Answer"
2
```

## scan {#scan}

`scan(options?)`

Walks through string keys with their values, a page at a time. Options: prefix, limit, cursor.

**Answers:** { cursor, entries }. cursor is null at the end.

```js
await db.scan({ prefix: "user:", limit: 100 });
```

```js title="Answer"
{
  cursor: null,
  entries: [ { key: 'user:1', value: 'Asha' }, { key: 'user:2', value: 'Ravi' } ]
}
```
