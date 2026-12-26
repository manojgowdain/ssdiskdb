---
title: "Sorted sets: JavaScript API"
description: "The sorted sets methods of the SSDiskDB client for JavaScript and TypeScript: zset, zget, zscore, zincrby and more, each with an example and its real answer."
keywords: ["SSDiskDB zset JavaScript","SSDiskDB zget JavaScript","SSDiskDB zscore JavaScript","SSDiskDB zincrby JavaScript"]
slug: /api/sorted-sets/
sidebar_label: "Sorted sets"
sidebar_position: 8
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A sorted set keeps members ordered by a number, their score. Use it for leaderboards, priorities and anything you look up by time.

`db` is a [connected client](/api/client/). For a complete program, see [Leaderboard](/how-to/nodejs/build-a-leaderboard/).

## zset {#zset}

`zset(name, member, score, options?)`

Writes a sorted-set member with its score. Option ttl makes only this member expire.

**Answers:** 1.

```js
await db.zset("scores", "asha", 10);
```

```js title="Answer"
1
```

## zget {#zget}

`zget(name, member)`

Reads a member's score.

**Answers:** The score, or undefined if there is none.

```js
await db.zget("scores", "asha");
```

```js title="Answer"
10
```

## zscore {#zscore}

`zscore(name, member)`

Reads a member's score.

**Answers:** The score, or undefined if there is none.

```js
await db.zscore("scores", "asha");
```

```js title="Answer"
10
```

## zincrby {#zincrby}

`zincrby(name, member, amount)`

Adds to a member's score, starting from 0.

**Answers:** The new score.

```js
await db.zincrby("scores", "asha", 5);
```

```js title="Answer"
15
```

## zrange {#zrange}

`zrange(name, start, stop, options?)`

Reads members by position, lowest score first. Negative positions count from the end. Option withScores adds scores.

**Answers:** An array of members, or of { member, score }.

```js
await db.zrange("scores", 0, 1);
```

```js title="Answer"
[ 'asha', 'ravi' ]
```

## zrevrange {#zrevrange}

`zrevrange(name, start, stop, options?)`

Reads members by position, highest score first.

**Answers:** An array of members, or of { member, score }.

```js
await db.zrevrange("scores", 0, 1, { withScores: true });
```

```js title="Answer"
[ { member: 'mei', score: 40 }, { member: 'ravi', score: 25 } ]
```

## zrangebyscore {#zrangebyscore}

`zrangebyscore(name, min, max, options?)`

Reads members whose score is between min and max, lowest first. "(10" leaves 10 out; "-inf" and "+inf" are open ends. Options: withScores, offset, count.

**Answers:** An array of members, or of { member, score }.

```js
await db.zrangebyscore("scores", "(10", "+inf", { count: 10 });
```

```js title="Answer"
[ 'ravi', 'mei' ]
```

## zrevrangebyscore {#zrevrangebyscore}

`zrevrangebyscore(name, max, min, options?)`

Reads members whose score is between max and min, highest first.

**Answers:** An array of members, or of { member, score }.

```js
await db.zrevrangebyscore("scores", "+inf", 20);
```

```js title="Answer"
[ 'mei', 'ravi' ]
```

## zrank {#zrank}

`zrank(name, member)`

Finds a member's position, counting from 0 at the lowest score.

**Answers:** The position, or undefined if there is none.

```js
await db.zrank("scores", "asha");
```

```js title="Answer"
0
```

## zrevrank {#zrevrank}

`zrevrank(name, member)`

Finds a member's position, counting from 0 at the highest score.

**Answers:** The position, or undefined if there is none.

```js
await db.zrevrank("scores", "asha");
```

```js title="Answer"
2
```

## zcard {#zcard}

`zcard(name)`

Counts the members of a sorted set.

**Answers:** The number of members.

```js
await db.zcard("scores");
```

```js title="Answer"
3
```

## zcount {#zcount}

`zcount(name, min, max)`

Counts members whose score is between min and max.

**Answers:** The number of members.

```js
await db.zcount("scores", "(10", "+inf");
```

```js title="Answer"
2
```

## zrem {#zrem}

`zrem(name, member)`

The same as zdel.

**Answers:** 1 if it existed, otherwise 0.

```js
await db.zrem("scores", "asha");
```

```js title="Answer"
1
```

## zdel {#zdel}

`zdel(name, member)`

Removes a member from a sorted set.

**Answers:** 1 if it existed, otherwise 0.

```js
await db.zdel("scores", "asha");
```

```js title="Answer"
1
```

## zremrangebyscore {#zremrangebyscore}

`zremrangebyscore(name, min, max)`

Removes members whose score is between min and max.

**Answers:** The number removed.

```js
await db.zremrangebyscore("scores", "-inf", 25);
```

```js title="Answer"
2
```
