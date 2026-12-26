---
title: "Sets: JavaScript API"
description: "The sets methods of the SSDiskDB client for JavaScript and TypeScript: sadd, srem, smembers, sismember and more, each with an example and its real answer."
keywords: ["SSDiskDB sadd JavaScript","SSDiskDB srem JavaScript","SSDiskDB smembers JavaScript","SSDiskDB sismember JavaScript"]
slug: /api/sets/
sidebar_label: "Sets"
sidebar_position: 7
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A set holds each member once, in no particular order.

`db` is a [connected client](/api/client/).

## sadd {#sadd}

`sadd(name, values)`

Adds members to a set.

**Answers:** The number that were new.

```js
await db.sadd("tags", ["fast", "disk"]);
```

```js title="Answer"
1
```

## srem {#srem}

`srem(name, values)`

Removes members from a set.

**Answers:** The number removed.

```js
await db.srem("tags", ["fast"]);
```

```js title="Answer"
1
```

## smembers {#smembers}

`smembers(name)`

Reads a whole set.

**Answers:** An array of members, in no promised order.

```js
await db.smembers("tags");
```

```js title="Answer"
[ 'fast' ]
```

## sismember {#sismember}

`sismember(name, value)`

Checks whether a set has a member.

**Answers:** true or false.

```js
await db.sismember("tags", "fast");
```

```js title="Answer"
true
```

## scard {#scard}

`scard(name)`

Counts the members of a set.

**Answers:** The number of members.

```js
await db.scard("tags");
```

```js title="Answer"
1
```
