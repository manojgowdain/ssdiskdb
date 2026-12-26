---
title: "JSON documents: JavaScript API"
description: "The json documents methods of the SSDiskDB client for JavaScript and TypeScript: jsonset, jsonget, jsondel, each with an example and its real answer."
keywords: ["SSDiskDB jsonset JavaScript","SSDiskDB jsonget JavaScript","SSDiskDB jsondel JavaScript"]
slug: /api/json/
sidebar_label: "JSON documents"
sidebar_position: 11
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A JSON key holds a document that you can read and change by path: `$` is the whole document, and `$.user.name` one part of it.

`db` is a [connected client](/api/client/).

## jsonset {#jsonset}

`jsonset(key, value, path?)`

Writes a JSON document, or the part of it at a path such as $.address.city.

**Answers:** true.

```js
await db.jsonset("cart:1", { items: 2, user: { name: "Asha" } });
```

```js title="Answer"
true
```

## jsonget {#jsonget}

`jsonget(key, path?)`

Reads a JSON document, or the part of it at a path.

**Answers:** The value, or undefined if there is none.

```js
await db.jsonget("cart:1", "$.user.name");
```

```js title="Answer"
'Asha'
```

## jsondel {#jsondel}

`jsondel(key, path?)`

Deletes a JSON document, or the part of it at a path.

**Answers:** 1 if something was deleted, otherwise 0.

```js
await db.jsondel("cart:1", "$.items");
```

```js title="Answer"
1
```
