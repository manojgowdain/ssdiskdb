---
title: "Cache a Database Query in Node.js"
description: "Cache slow database queries in Node.js with SSDiskDB: read the cache first, load on a miss, expire old answers and delete them when the data changes."
keywords: ["Node.js cache database query", "cache-aside Node.js", "persistent cache JavaScript"]
slug: /examples/cache/
sidebar_label: "Cache"
sidebar_position: 1
---

Look in the cache first. If the answer is not there, ask the database and keep the answer for a while. The cache is on disk, so it is still warm after a restart.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

async function cached(key, ttl, load) {
  const hit = await db.get(key);
  if (hit !== undefined) return hit;
  const value = await load();
  await db.set(key, value, { ttl });
  return value;
}

// Stands in for your database
async function loadUser(id) {
  console.log("asking the database");
  return { id, name: "Asha" };
}

const getUser = (id) => cached(`user:${id}`, 5 * 60_000, () => loadUser(id));

console.log((await getUser(1)).name);
console.log((await getUser(1)).name);

// The user changed: forget the old answer
await db.del("user:1");
console.log((await getUser(1)).name);

await db.close();
```

```text output
asking the database
Asha
Asha
asking the database
Asha
```

## How it works {#how}

1. The second call finds the value and does not ask the database.
2. `ttl` is in milliseconds. Choose how old an answer may be.
3. Delete the key when the data changes, so nobody reads the old one.

`undefined` means "not in the cache". If your loader can answer "nothing found", store `null`, so that you do not ask again every time.

## Methods used {#methods}

[`get`](/api/strings/#get), [`set`](/api/strings/#set), [`del`](/api/keys/#del)
