---
title: "Build a Leaderboard in Node.js"
description: "Build a leaderboard in Node.js with an SSDiskDB sorted set: add points, read the top players and find the place of one player."
keywords: ["leaderboard Node.js", "sorted set JavaScript", "ranking Node.js"]
slug: /how-to/nodejs/build-a-leaderboard/
sidebar_label: "Leaderboard"
sidebar_position: 4
---

A sorted set keeps its members in order of their score, so you never sort anything yourself.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

await db.zincrby("leaderboard", "asha", 50);
await db.zincrby("leaderboard", "ravi", 30);
await db.zincrby("leaderboard", "mei", 40);
await db.zincrby("leaderboard", "asha", 20);

const top = await db.zrevrange("leaderboard", 0, 2, { withScores: true });
top.forEach(({ member, score }, index) => console.log(`${index + 1}. ${member} ${score}`));

const place = await db.zrevrank("leaderboard", "ravi");
console.log(`ravi is number ${place + 1}`);

await db.close();
```

```text output
1. asha 70
2. mei 40
3. ravi 30
ravi is number 3
```

## How it works {#how}

1. `zincrby` adds points. A new player starts at 0.
2. `zrevrange(name, 0, 2)` reads the three highest scores.
3. `zrevrank` counts from 0, and answers `undefined` for someone without a score.

For a weekly table, use one key for each week, such as `leaderboard:2026-w52`.

## Methods used {#methods}

[`zincrby`](/api/sorted-sets/#zincrby), [`zrevrange`](/api/sorted-sets/#zrevrange), [`zrevrank`](/api/sorted-sets/#zrevrank)
