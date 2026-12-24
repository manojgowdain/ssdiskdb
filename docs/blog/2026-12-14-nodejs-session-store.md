---
slug: nodejs-session-store
title: "A Persistent Session Store for Node.js Applications"
description: "Store user sessions in SSDiskDB with expiring keys and sliding expiration, keep users signed in across restarts, and plug it into express-session with a store."
keywords: ["Node.js session store", "express-session store", "persistent sessions Node.js", "session storage without Redis", "sliding session expiration"]
tags: [tutorial, nodejs]
authors: [ssdiskdb]
date: 2026-12-14
---

Sessions are the classic small, hot, expiring data: read on every request, written occasionally, and useless after the user leaves. Keeping them in process memory signs everyone out on deploy. SSDiskDB keeps them on disk with an expiry time, so sessions survive restarts and clean themselves up.

<!-- truncate -->

## The problem {#problem}

The default in-memory session store of many frameworks is not meant for production: it leaks memory, is not shared between processes, and is wiped on restart.

## How it works {#how}

Store each session as one key (`sess:<id>`) holding a JSON object, with a TTL equal to the session lifetime. On each request, read it and extend the TTL (sliding expiration). Logout deletes the key.

## Implementation {#implementation}

```js runnable
import { randomUUID } from "node:crypto";
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", { cache: { enabled: true, maxEntries: 10_000 } });
const LIFETIME = 30 * 60_000; // 30 minutes of inactivity

async function createSession(data) {
  const id = randomUUID();
  await db.set(`sess:${id}`, data, { ttl: LIFETIME });
  return id;
}

async function readSession(id) {
  const data = await db.get(`sess:${id}`);
  if (data !== undefined) await db.pexpire(`sess:${id}`, LIFETIME); // sliding expiration
  return data;
}

async function destroySession(id) {
  await db.del(`sess:${id}`);
}

const id = await createSession({ userId: 42, role: "editor" });
console.log(await readSession(id));
console.log((await db.pttl(`sess:${id}`)) > 29 * 60_000);
await destroySession(id);
console.log(await readSession(id));
await db.close();
```

```text output
{ userId: 42, role: 'editor' }
true
undefined
```

## With express-session {#express-session}

[express-session](https://www.npmjs.com/package/express-session) accepts any store that implements `get`, `set` and `destroy` (and optionally `touch`). A minimal adapter:

```js
import session from "express-session";
import SSDiskDB from "@manojgowdain/ssdiskdb";

class SSDiskDBStore extends session.Store {
  constructor(db, prefix = "sess:") {
    super();
    this.db = db;
    this.prefix = prefix;
  }
  ttlOf(sess) {
    const expires = sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime() : undefined;
    return expires ? Math.max(1, expires - Date.now()) : 24 * 60 * 60_000;
  }
  get(sid, callback) {
    this.db.get(this.prefix + sid).then((sess) => callback(null, sess ?? null), callback);
  }
  set(sid, sess, callback) {
    this.db.set(this.prefix + sid, sess, { ttl: this.ttlOf(sess) }).then(() => callback?.(null), callback);
  }
  touch(sid, sess, callback) {
    this.db.pexpire(this.prefix + sid, this.ttlOf(sess)).then(() => callback?.(null), callback);
  }
  destroy(sid, callback) {
    this.db.del(this.prefix + sid).then(() => callback?.(null), callback);
  }
}

const db = new SSDiskDB("./sessions");
app.use(session({ store: new SSDiskDBStore(db), secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false }));
```

This adapter is example code for your application, not part of the SSDiskDB package.

## Use cases {#use-cases}

Web app sessions, API refresh tokens, multi-step form state, short-lived OAuth state values.

## Advantages {#advantages}

Users stay signed in across deploys, expired sessions disappear automatically, and the hottest sessions can be served from the in-memory cache.

## Limitations and considerations {#limitations}

- Several application processes must share one SSDiskDB server instead of each opening the folder.
- Session objects must be JSON-serializable.

## Performance considerations {#performance}

Sliding expiration writes on every read. If that is too much, extend the TTL only when less than half of it remains (`pttl` first).

## FAQ {#faq}

### What happens to expired sessions?

They read as missing immediately and are removed from disk by the background expiry worker.

### Can I list a user's sessions?

Store session IDs in a set per user (`sadd("user:42:sessions", [id])`) and remove them on logout.

## Related {#related}

- [TTL and key expiration](/blog/ttl-key-expiration-nodejs/)
- [Express.js caching middleware](/blog/express-caching-middleware/)
- [Persistent caching in Node.js](/blog/nodejs-persistent-caching/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
