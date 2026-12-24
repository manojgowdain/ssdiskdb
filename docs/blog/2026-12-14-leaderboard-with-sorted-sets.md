---
slug: leaderboard-with-sorted-sets
title: "Build a Leaderboard with Sorted Sets in Node.js"
description: "Build a persistent leaderboard in Node.js with SSDiskDB sorted sets: increment scores, read the top N, find a rank, query score ranges and trim old entries."
keywords: ["Node.js leaderboard", "sorted set Node.js", "zrangebyscore JavaScript", "persistent leaderboard database", "ranking with sorted sets"]
tags: [tutorial, data-structures]
authors: [ssdiskdb]
date: 2026-12-14
---

Leaderboards need fast "top N", "what is my rank" and "who scored between X and Y" queries while scores change constantly. Sorted sets keep members ordered by score so those queries read only the part of the set they return. SSDiskDB's sorted sets are persistent and indexed on disk.

<!-- truncate -->

## The problem {#problem}

Sorting all players on every request is fine for a hundred players and slow for a hundred thousand. Keeping a sorted structure in memory is lost on restart.

## How it works {#how}

Each member is stored with its score, plus an index row whose key encodes the score so that LevelDB's sorted order equals numeric order. "Top 10" walks the index backwards and stops after ten entries. Ties are ordered by member name, as in Redis.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
const board = "leaderboard:season-1";

await db.zset(board, "ada", 120);
await db.zset(board, "lin", 95);
await db.zset(board, "sam", 140);
await db.zincrby(board, "lin", 60); // lin scores 60 more points

console.log(await db.zrevrange(board, 0, 2, { withScores: true }));
console.log("ada's rank:", (await db.zrevrank(board, "ada")) + 1);
console.log("100 or more:", await db.zrangebyscore(board, 100, "+inf"));
console.log("above 130:", await db.zcount(board, "(130", "+inf"));

await db.zremrangebyscore(board, "-inf", "(130"); // keep only scores >= 130
console.log("after trim:", await db.zcard(board));
await db.close();
```

```text output
[
  { member: 'lin', score: 155 },
  { member: 'sam', score: 140 },
  { member: 'ada', score: 120 }
]
ada's rank: 3
100 or more: [ 'ada', 'sam', 'lin' ]
above 130: 2
after trim: 2
```

Score bounds accept numbers, `"-inf"`, `"+inf"`, and `"(n"` for an exclusive bound.

## Use cases {#use-cases}

Game leaderboards, trending items (score = views), priority queues, scheduled jobs (score = run time), sliding-window rate limits (score = timestamp).

## Advantages {#advantages}

Range and top-N queries read only what they return, scores update atomically with `zincrby`, and everything persists.

## Limitations and considerations {#limitations}

- Scores must be finite numbers.
- `zcard` and rank queries count index entries, so they get slower as a set grows into the hundreds of thousands.
- Lexicographic ranges and set operations (union, intersection) are not implemented.

## Performance considerations {#performance}

On a 20,000-member set, a top-10 query takes under a millisecond embedded ([performance](/performance/)).

## FAQ {#faq}

### How do I page through a leaderboard?

`zrevrange(board, 50, 99)` returns ranks 51 to 100.

### Can a member have a TTL?

Yes: `zset(board, member, score, { ttl })` expires that member only.

## Related {#related}

- [Sorted sets documentation](/features/sorted-sets/)
- [Rate limiting with sorted sets](/blog/rate-limiting-nodejs/)
- [SSDiskDB vs Redis](/blog/ssdiskdb-vs-redis/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
