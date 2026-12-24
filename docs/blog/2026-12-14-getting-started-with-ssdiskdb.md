---
slug: getting-started-with-ssdiskdb
title: "Getting Started with SSDiskDB in Node.js"
description: "Install SSDiskDB from npm, open a database, store and read values, set expiry times, use hashes and sorted sets and close cleanly: a first program in minutes."
keywords: ["getting started with SSDiskDB", "install SSDiskDB npm", "Node.js key-value database tutorial", "npm caching database", "embedded database for Node.js"]
tags: [tutorial, nodejs]
authors: [ssdiskdb]
date: 2026-12-14
---

This tutorial takes you from an empty folder to a working SSDiskDB program: install the package, store data, add expiry times, use a hash and a sorted set, and close the database properly. Every example runs as shown.

<!-- truncate -->

## What you need {#requirements}

Node.js 20 or later and a project folder. SSDiskDB uses LevelDB through a native module that ships prebuilt for Linux, macOS and Windows.

```bash
mkdir ssdiskdb-demo && cd ssdiskdb-demo
npm init -y
npm pkg set type=module
npm install @manojgowdain/ssdiskdb@0.5
```

## Step 1: open a database and store a value {#step-1}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data"); // created if it does not exist
await db.set("greeting", "Hello, SSDiskDB");
console.log(await db.get("greeting"));
console.log(await db.get("missing")); // missing keys are undefined
await db.close();
```

```text output
Hello, SSDiskDB
undefined
```

`new SSDiskDB()` opens the folder in the background; every method waits for it. Run the program twice: the value is still there the second time, because it is on disk.

## Step 2: objects, numbers and expiry {#step-2}

Values can be any JSON value or a `Buffer`. TTLs are in **milliseconds**.

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("user:1", { name: "Ada", roles: ["admin"] });
await db.set("otp:1", "493021", { ttl: 5 * 60_000 }); // five minutes
console.log((await db.get("user:1")).roles);
console.log(await db.incr("visits"), await db.incr("visits"));
console.log((await db.ttl("otp:1")) > 290_000);
await db.close();
```

```text output
[ 'admin' ]
1 2
true
```

## Step 3: hashes and sorted sets {#step-3}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.hmset("product:9", { name: "Lamp", stock: 3 });
await db.hincrby("product:9", "stock", -1);
console.log(await db.hgetall("product:9"));

await db.zset("scores", "ada", 31);
await db.zset("scores", "lin", 45);
console.log(await db.zrevrange("scores", 0, -1));
await db.close();
```

```text output
{ name: 'Lamp', stock: 2 }
[ 'lin', 'ada' ]
```

## Step 4: close the database {#step-4}

Always `await db.close()` when the program ends or the server shuts down. It stops the background expiry worker and releases the folder lock, so another process can open it.

## Use cases {#use-cases}

Persistent caches, session storage, counters and rate limits, leaderboards, job queues for one process, configuration and feature flags.

## Limitations and considerations {#limitations}

One process opens a folder at a time. To use the same data from several processes, run [an SSDiskDB server](/blog/start-ssdiskdb-server/).

## FAQ {#faq}

### Does it work with CommonJS?

Yes: `const { default: SSDiskDB, connect } = require("@manojgowdain/ssdiskdb");`.

### Is there a TypeScript type for every method?

Yes, the package ships its declarations.

## Related {#related}

- [Store and retrieve key-value data](/blog/nodejs-key-value-store/)
- [TTL and key expiration](/blog/ttl-key-expiration-nodejs/)
- [Start an SSDiskDB server](/blog/start-ssdiskdb-server/)
- [Node.js API documentation](/sdks/nodejs/)

**Next:** read the [installation guide](/guides/how-to-install-ssdiskdb/) for Docker and Deno, or browse the [source on GitHub](https://github.com/manojgowdain/ssdiskdb).
