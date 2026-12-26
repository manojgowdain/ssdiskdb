---
title: "SSDiskDB with TypeScript"
description: "Types for SSDiskDB in TypeScript: the client type, typing the values you read, typed job queues and topics, and checking data before you trust it."
keywords: ["SSDiskDB TypeScript", "typed key-value store TypeScript", "SSDiskDB types"]
slug: /typescript/
sidebar_label: "TypeScript"
sidebar_position: 7
---

The package has its own types. There is nothing else to install.

## The client {#client}

```ts
import { connect, type SSDiskDBClient } from "@manojgowdain/ssdiskdb";

const db: SSDiskDBClient = await connect(process.env.SSDISKDB_URL!);
```

## Values {#values}

`get` returns `any`, because the server does not know your types. Say what you expect, and include `undefined` for a missing key:

```ts
interface User { name: string; plan: "free" | "pro" }

async function getUser(id: string): Promise<User | undefined> {
  return db.get(`user:${id}`);
}
```

TypeScript does not check stored data. If someone else writes it, check it with a library such as Zod.

## Queues and topics {#generic}

These take a type, and use it for everything that goes in and out:

```ts
interface Email { to: string; template: string }

const emails = db.queue<Email>("emails");
await emails.add({ to: "asha@example.com", template: "welcome" });

emails.process(async (job) => {
  console.log(job.data.to); // string
});
```

## Useful types {#types}

`ConnectOptions`, `SetOptions`, `AtomicRequest`, `AtomicResult`, `RateLimitResult`, `QueueJob`, `StreamEntry`, `Lease`, `Worker`.
