---
slug: start-ssdiskdb-server
title: "How to Start an SSDiskDB Server and Connect Your Apps"
description: "Run SSDiskDB as a server with the ssdiskdb CLI: create the admin account, open the dashboard, register an app, connect over gRPC with an API key, use the CLI."
keywords: ["start SSDiskDB server", "ssdiskdb start", "SSDiskDB dashboard", "SSDiskDB gRPC connection", "self-hosted key-value server"]
tags: [tutorial, operations]
authors: [ssdiskdb]
date: 2026-12-14
---

Embedded mode is ideal for one process. When several processes or services need the same data, run SSDiskDB as a server: one process owns the database folder and the others connect over gRPC or HTTP with an API key.

<!-- truncate -->

## The problem {#problem}

LevelDB locks its folder: a second process cannot open it. Sharing data between a web server, a worker and a cron job needs one owner and a network protocol.

## How server mode works {#how}

`ssdiskdb start` opens the folder and starts:

| Listener | Port | Used by |
| --- | --- | --- |
| Dashboard and HTTP RPC | 8971 | Browser, `ssdiskdb://` clients |
| gRPC | 8972 | Applications (recommended) |
| Redis protocol (optional) | `--resp-port` | Redis client libraries |

Each registered application authenticates with its own API key and sees only its own namespace.

## Implementation {#implementation}

```bash
# Create the dashboard admin (there is no default account)
npx ssdiskdb credentials --username admin --password 'choose-a-long-password' --path ./data

# Register an application; note the API key it prints
npx ssdiskdb server add worker-1 --path ./data

# Start the server
npx ssdiskdb start --path ./data
```

Open `http://localhost:8971` and sign in to browse keys, run operations and see live statistics. From the application:

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(`ssdiskdb+grpc://${process.env.SSDISKDB_API_KEY}@localhost:8972/worker-1`);
await db.set("job:42", { status: "queued" });
console.log(await db.get("job:42")); // { status: 'queued' }
await db.close();
```

The CLI works against the running server too; it forwards to it automatically:

```bash
npx ssdiskdb db call get '["client:worker-1:job:42"]' --path ./data  # the app's keys live in its namespace
npx ssdiskdb info --path ./data                         # statistics and disk usage
npx ssdiskdb health --path ./data
```

## Why developers need it {#why}

One source of data for several processes, a dashboard for inspection, per-application isolation and keys, and remote access from other hosts.

## Use cases {#use-cases}

Shared caches for a cluster of Node.js workers, a central session store, a small key-value service for internal tools.

## Advantages {#advantages}

No separate database server to learn, the same API locally and remotely, and maintenance (backups, health) from the same CLI.

## Limitations and considerations {#limitations}

- Pub/Sub subscriptions and MULTI/EXEC are local-only; `atomic()` and `cas()` work remotely.
- Expose ports beyond localhost only with TLS (`--tls-key`, `--tls-cert`) and a firewall.

## Performance considerations {#performance}

Each remote call is a network round trip. Batch reads with `mget` and writes with `mset` or `atomic`.

## FAQ {#faq}

### Can a remote application read another application's keys?

No. Each API key maps to a namespace (`client:<id>:`) that the server applies to every call.

### How do I stop the server?

Ctrl+C or `SIGTERM`; it closes the database cleanly.

## Related {#related}

- [Self-hosted Redis alternative](/blog/self-hosted-redis-alternative/)
- [Production configuration](/blog/ssdiskdb-production-configuration/)
- [Connect over gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
- [CLI reference](/cli/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
