---
title: "Keys and expiry: JavaScript API"
description: "The keys and expiry methods of the SSDiskDB client for JavaScript and TypeScript: del, unlink, exists, type and more, each with an example and its real answer."
keywords: ["SSDiskDB del JavaScript","SSDiskDB unlink JavaScript","SSDiskDB exists JavaScript","SSDiskDB type JavaScript"]
slug: /api/keys/
sidebar_label: "Keys and expiry"
sidebar_position: 4
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

These operations work on keys of every type. Names are the ones your application uses, without any prefix.

`db` is a [connected client](/api/client/). For a complete program, see [User sessions](/how-to/nodejs/store-user-sessions/).

## del {#del}

`del(key, options?)`

Deletes a key of any type, with all its fields or items. Option type limits it to one type.

**Answers:** 1 if something was deleted, otherwise 0.

```js
await db.del("user:1");
```

```js title="Answer"
1
```

## unlink {#unlink}

`unlink(key, options?)`

The same as del.

**Answers:** 1 if something was deleted, otherwise 0.

```js
await db.unlink("user:1");
```

```js title="Answer"
1
```

## exists {#exists}

`exists(key)`

Checks whether a key of any type exists.

**Answers:** true or false.

```js
await db.exists("user:1");
```

```js title="Answer"
true
```

## type {#type}

`type(key)`

Names the type of a key.

**Answers:** string, hash, zset, list, set, stream, json, pf, geo or none.

```js
await db.type("profile:1");
```

```js title="Answer"
'hash'
```

## expire {#expire}

`expire(key, milliseconds)`

Makes a key, of any type, expire after this many milliseconds.

**Answers:** true, or false if the key does not exist.

```js
await db.expire("user:1", 60000);
```

```js title="Answer"
true
```

## pexpire {#pexpire}

`pexpire(key, milliseconds)`

The same as expire.

**Answers:** true, or false if the key does not exist.

```js
await db.pexpire("user:1", 60000);
```

```js title="Answer"
true
```

## expireat {#expireat}

`expireat(key, timestamp)`

Makes a key expire at a moment, in milliseconds since 1970.

**Answers:** true, or false if the key does not exist.

```js
await db.expireat("user:1", 4102444800000);
```

```js title="Answer"
true
```

## ttl {#ttl}

`ttl(key)`

Reads how long a key has left.

**Answers:** Milliseconds; -1 if it never expires, -2 if it does not exist.

```js
await db.ttl("session:1");
```

```js title="Answer"
59998
```

## pttl {#pttl}

`pttl(key)`

The same as ttl.

**Answers:** Milliseconds; -1 if it never expires, -2 if it does not exist.

```js
await db.pttl("session:1");
```

```js title="Answer"
59998
```

## persist {#persist}

`persist(key)`

Removes a key's expiry.

**Answers:** true if it had one, otherwise false.

```js
await db.persist("session:1");
```

```js title="Answer"
true
```

## rename {#rename}

`rename(key, newKey)`

Renames a key, replacing whatever newKey held. Keeps the expiry.

**Answers:** undefined. A missing key is an error.

```js
await db.rename("user:1", "user:2");
```

```js title="Answer"
undefined
```

## renamenx {#renamenx}

`renamenx(key, newKey)`

Renames a key only if newKey does not exist.

**Answers:** true if renamed, otherwise false.

```js
await db.renamenx("user:1", "user:2");
```

```js title="Answer"
true
```

## keys {#keys}

`keys(pattern?)`

Lists every key matching a pattern (* and ?). Reads the whole keyspace: use scanKeys on a large one.

**Answers:** An array of key names.

```js
await db.keys("user:*");
```

```js title="Answer"
[ 'user:1' ]
```

## scanKeys {#scanKeys}

`scanKeys(options?)`

Walks through key names a page at a time. Options: cursor, match, count, type.

**Answers:** { cursor, keys }. Pass cursor back until it is "0".

```js
await db.scanKeys({ match: "user:*", count: 100 });
```

```js title="Answer"
{ cursor: '0', keys: [ 'user:1' ] }
```

## randomkey {#randomkey}

`randomkey()`

Picks a key at random.

**Answers:** A key name, or undefined if there is none.

```js
await db.randomkey();
```

```js title="Answer"
'user:1'
```

## dbsize {#dbsize}

`dbsize()`

Counts keys. Reads the whole keyspace.

**Answers:** The number of keys.

```js
await db.dbsize();
```

```js title="Answer"
2
```
