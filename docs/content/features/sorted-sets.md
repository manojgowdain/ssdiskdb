---
title: "Sorted Sets in SSDiskDB"
description: "Use SSDiskDB sorted-set methods to associate members with numeric scores, inspect order and rank, and understand storage and transport constraints."
keywords: ["SSDiskDB sorted sets","Node.js score-ranked collection","LevelDB sorted-set API","persistent member scores","add a score with zset in SSDiskDB","get sorted-set rank in Node.js"]
slug: /features/sorted-sets/
sidebar_position: 10
---

The SSDiskDB sorted-set API associates members with numeric scores. Local methods include `zset`, `zget`, `zrange`, `zrank`, `zscore`, `zcard`, and delete operations.

## How it works {#how-it-works}

Write a member's score with `zset`; call `zrange` to read members in score order or `zscore` to retrieve one score. The current implementation iterates and sorts matching records for range-style methods.

## Example {#example}

```js
await db.zset("leaderboard", "team-a", 120);
await db.zset("leaderboard", "team-b", 95);
const top = await db.zrange("leaderboard", 0, 1);
```

## Limitations and trade-offs {#limitations}

Score-bound and lexicographic command families are not implemented. Scores must be finite numbers. Every method is available locally, over HTTP RPC and over gRPC. Large range operations scan and sort members rather than using a dedicated score index.

## Frequently asked questions {#faq}

### Does `zrange` return members sorted by score? {#faq-1}

Yes, the current implementation orders entries by score and then member name.

### Does SSDiskDB match Redis ZSET behavior? {#faq-2}

No. The API is Redis-inspired but has a smaller method set and different semantics.

## Related documentation {#related}

- [Sets in SSDiskDB](/features/sets/)
- [Batch Operations in SSDiskDB](/features/batch-operations/)
- [SSDiskDB gRPC API](/grpc/)
