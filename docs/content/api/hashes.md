---
title: "Hashes: JavaScript API"
description: "The hashes methods of the SSDiskDB client for JavaScript and TypeScript: hset, hmset, hget, hmget and more, each with an example and its real answer."
keywords: ["SSDiskDB hset JavaScript","SSDiskDB hmset JavaScript","SSDiskDB hget JavaScript","SSDiskDB hmget JavaScript"]
slug: /api/hashes/
sidebar_label: "Hashes"
sidebar_position: 5
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A hash is a set of named fields under one key. Each field is stored on its own, so reading or changing one does not touch the others.

`db` is a [connected client](/api/client/).

## hset {#hset}

`hset(name, field, value, options?)`

Writes one field of a hash. Option ttl makes only this field expire.

**Answers:** 1.

```js
await db.hset("profile:1", "name", "Asha");
```

```js title="Answer"
1
```

## hmset {#hmset}

`hmset(name, values, options?)`

Writes several fields of a hash in one atomic batch. Option ttl applies to each of them.

**Answers:** The number of fields written.

```js
await db.hmset("profile:1", { name: "Asha", city: "Mysuru" });
```

```js title="Answer"
2
```

## hget {#hget}

`hget(name, field)`

Reads one field of a hash.

**Answers:** The value, or undefined if there is none.

```js
await db.hget("profile:1", "name");
```

```js title="Answer"
'Asha'
```

## hmget {#hmget}

`hmget(name, fields)`

Reads several fields of a hash.

**Answers:** An array in the same order, with undefined for missing fields.

```js
await db.hmget("profile:1", ["name", "phone"]);
```

```js title="Answer"
[ 'Asha', undefined ]
```

## hgetall {#hgetall}

`hgetall(name)`

Reads a whole hash.

**Answers:** An object, empty if the hash does not exist.

```js
await db.hgetall("profile:1");
```

```js title="Answer"
{ city: 'Mysuru', name: 'Asha' }
```

## hdel {#hdel}

`hdel(name, field)`

Deletes one field of a hash.

**Answers:** 1 if it existed, otherwise 0.

```js
await db.hdel("profile:1", "city");
```

```js title="Answer"
1
```

## hexists {#hexists}

`hexists(name, field)`

Checks whether a hash has a field.

**Answers:** true or false.

```js
await db.hexists("profile:1", "city");
```

```js title="Answer"
true
```

## hlen {#hlen}

`hlen(name)`

Counts the fields of a hash.

**Answers:** The number of fields.

```js
await db.hlen("profile:1");
```

```js title="Answer"
2
```

## hkeys {#hkeys}

`hkeys(name)`

Lists the field names of a hash.

**Answers:** An array of names.

```js
await db.hkeys("profile:1");
```

```js title="Answer"
[ 'city', 'name' ]
```

## hvals {#hvals}

`hvals(name)`

Lists the values of a hash.

**Answers:** An array of values.

```js
await db.hvals("profile:1");
```

```js title="Answer"
[ 'Mysuru', 'Asha' ]
```

## hincrby {#hincrby}

`hincrby(name, field, amount)`

Adds to a whole number in a hash field, starting from 0.

**Answers:** The new number.

```js
await db.hincrby("stats", "views", 5);
```

```js title="Answer"
15
```
