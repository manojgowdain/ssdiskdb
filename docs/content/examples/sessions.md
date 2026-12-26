---
title: "Store User Sessions in Node.js"
description: "Store login sessions in Node.js with SSDiskDB: create a session that expires, extend it on every request and delete it on sign-out."
keywords: ["session store Node.js", "user sessions JavaScript", "sliding expiration Node.js"]
slug: /how-to/nodejs/store-user-sessions/
sidebar_label: "User sessions"
sidebar_position: 2
---

A session is a value under a random ID that expires when the user is quiet. Users stay signed in when you restart your application.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const THIRTY_MINUTES = 30 * 60_000;

async function signIn(user) {
  const id = crypto.randomUUID();
  await db.set(`session:${id}`, { user }, { ttl: THIRTY_MINUTES });
  return id; // send it in a cookie
}

async function loadSession(id) {
  const session = await db.get(`session:${id}`);
  if (session) await db.expire(`session:${id}`, THIRTY_MINUTES);
  return session;
}

const signOut = (id) => db.del(`session:${id}`);

const id = await signIn("asha");
console.log(await loadSession(id));
await signOut(id);
console.log(await loadSession(id));

await db.close();
```

```text output
{ user: 'asha' }
undefined
```

## How it works {#how}

1. `crypto.randomUUID()` gives an ID that nobody can guess.
2. `expire` starts the 30 minutes again on every request.
3. After sign-out, or after 30 quiet minutes, `get` answers `undefined`.

Send the ID in a cookie with `HttpOnly`, `Secure` and `SameSite=Lax`.

## Methods used {#methods}

[`set`](/api/strings/#set), [`get`](/api/strings/#get), [`expire`](/api/keys/#expire), [`del`](/api/keys/#del)
