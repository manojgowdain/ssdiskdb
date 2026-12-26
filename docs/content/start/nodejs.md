---
title: "SSDiskDB for Node.js"
description: "Use SSDiskDB from Node.js: install the npm package, run a first program with ES modules or CommonJS, and find every example and method."
keywords: ["SSDiskDB Node.js", "Node.js persistent cache", "Node.js key-value database"]
slug: /nodejs/
sidebar_label: "Node.js"
sidebar_position: 3
---

```bash
npm install @manojgowdain/ssdiskdb
```

You need Node.js 20.19 or newer and a [running server](/install/#server).

## First program {#first}

```js runnable title="app.mjs"
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

// Gone after 30 minutes
await db.set("session:1", { user: "asha" }, { ttl: 30 * 60_000 });
console.log((await db.get("session:1")).user);

console.log(await db.incr("visits"));
await db.close();
```

```text output
asha
1
```

## CommonJS {#commonjs}

The package works with `require` too:

```js
const { connect } = require("@manojgowdain/ssdiskdb");

async function main() {
  const db = await connect(process.env.SSDISKDB_URL);
  console.log(await db.get("session:1"));
  await db.close();
}
main();
```

## Already using node-redis or ioredis? {#redis}

You can keep it. SSDiskDB also has a Redis port, where most commands work without changing your code. See [Redis compatibility](https://ssdiskdb.manojgowda.in/docs/resp/).

## Next {#next}

- [Connect](/connect/): other servers, HTTPS and errors
- [Examples](/examples/) and [frameworks](/frameworks/)
- [API reference](/api/)
