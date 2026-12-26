---
title: "Lists: JavaScript API"
description: "The lists methods of the SSDiskDB client for JavaScript and TypeScript: lpush, rpush, lpop, rpop and more, each with an example and its real answer."
keywords: ["SSDiskDB lpush JavaScript","SSDiskDB rpush JavaScript","SSDiskDB lpop JavaScript","SSDiskDB rpop JavaScript"]
slug: /api/lists/
sidebar_label: "Lists"
sidebar_position: 6
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A list keeps items in order. Push at one end and pop at the other, and it is a queue.

`db` is a [connected client](/api/client/). For a complete program, see [Job queue](/how-to/nodejs/build-a-job-queue/).

## lpush {#lpush}

`lpush(name, values)`

Adds items to the front of a list.

**Answers:** The new length.

```js
await db.lpush("jobs", ["urgent"]);
```

```js title="Answer"
4
```

## rpush {#rpush}

`rpush(name, values)`

Adds items to the end of a list.

**Answers:** The new length.

```js
await db.rpush("jobs", ["resize", "email"]);
```

```js title="Answer"
2
```

## lpop {#lpop}

`lpop(name)`

Takes the first item off a list.

**Answers:** The item, or undefined if there is none.

```js
await db.lpop("jobs");
```

```js title="Answer"
'resize'
```

## rpop {#rpop}

`rpop(name)`

Takes the last item off a list.

**Answers:** The item, or undefined if there is none.

```js
await db.rpop("jobs");
```

```js title="Answer"
'report'
```

## lrange {#lrange}

`lrange(name, start, stop)`

Reads items by position; 0 to -1 is the whole list.

**Answers:** An array of items.

```js
await db.lrange("jobs", 0, -1);
```

```js title="Answer"
[ 'resize', 'email', 'report' ]
```

## llen {#llen}

`llen(name)`

Counts the items of a list.

**Answers:** The length.

```js
await db.llen("jobs");
```

```js title="Answer"
3
```

## lindex {#lindex}

`lindex(name, index)`

Reads one item by position.

**Answers:** The item, or undefined if there is none.

```js
await db.lindex("jobs", 1);
```

```js title="Answer"
'email'
```
