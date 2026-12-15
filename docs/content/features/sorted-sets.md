---
title: "Sorted Sets and Score Ranges in SSDiskDB"
description: "SSDiskDB sorted sets keep members ordered by a LevelDB score index: top-N, rank and score-range queries, reverse ranges, increments and range removal."
keywords: ["SSDiskDB sorted sets","Node.js leaderboard database","LevelDB sorted-set index","zrangebyscore Node.js","persistent member scores","get sorted-set rank in Node.js"]
slug: /features/sorted-sets/
sidebar_position: 10
---

A sorted set maps members to numeric scores and keeps them ordered by score. Since 0.5 every set has a **score index** in LevelDB, so range queries read only the part of the set they return.

## Methods {#methods}

| Method | Result |
| --- | --- |
| `zset(name, member, score, { ttl? })` | add or update (Redis `ZADD`) |
| `zscore(name, member)` / `zget` | score or `undefined` |
| `zincrby(name, member, increment)` | new score (atomic; a missing member starts at 0) |
| `zrange(name, start, stop, { withScores? })` | members by rank, lowest first; negative indexes count from the end |
| `zrevrange(name, start, stop, { withScores? })` | highest first |
| `zrangebyscore(name, min, max, { withScores?, offset?, count? })` | members with min ≤ score ≤ max |
| `zrevrangebyscore(name, max, min, options)` | the same, highest first |
| `zcount(name, min, max)` | members in the score range |
| `zrank(name, member)` / `zrevrank` | 0-based rank, or `undefined` |
| `zcard(name)` | number of members |
| `zrem(name, member)` / `zdel` | 1 if removed |
| `zremrangebyscore(name, min, max)` | members removed (one batch) |

Score bounds are numbers or strings: `"-inf"`, `"+inf"`, and `"(5"` for an exclusive bound.

## Example {#example}

```js
await db.zset("leaderboard", "ada", 120);
await db.zset("leaderboard", "grace", 95);
await db.zincrby("leaderboard", "grace", 40);
await db.zrevrange("leaderboard", 0, 9, { withScores: true });
// [{ member: "grace", score: 135 }, { member: "ada", score: 120 }]
await db.zrangebyscore("leaderboard", "(100", "+inf");    // ["ada", "grace"]
await db.zrevrank("leaderboard", "ada");                  // 1
```

## How it works {#how-it-works}

Each member is a record `z:<name>:<member>` holding its score, plus an index row `zs:<name>:<score>:<member>` whose score is encoded so that LevelDB's byte order equals numeric order. Both are written in one batch. Range queries walk the index forwards or backwards and stop at the bound; equal scores are ordered by member bytes, as in Redis. Expired members are skipped at once and their index rows are removed by TTL cleanup.

On 20,000 members a top-10 range takes about 0.8 ms (65 ms in 0.4, which loaded and sorted the whole set). `zcard`, `zrank` and `zrevrank` still count index rows, so they are O(n).

## Limitations {#limitations}

Scores must be finite numbers. Lexicographic ranges (`ZRANGEBYLEX`) and set operations (`ZUNIONSTORE`, `ZINTERSTORE`) are not implemented. A database opened by 0.4 after 0.5 needs `ssdiskdb check --repair` before range queries are trusted again ([upgrade guide](/guides/upgrade-to-0-5/)).

## Related documentation {#related}

- [Transactions](/features/transactions/)
- [Redis compatibility](/resp/)
