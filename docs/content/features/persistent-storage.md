---
title: "Persistent Key-Value Storage for Node.js"
description: "SSDiskDB keeps every key on disk so data survives restarts and crashes: what persistence means, durability options, and how it differs from an in-memory store."
keywords: ["persistent Node.js key-value storage","disk-backed JavaScript database","embedded database persistence","LevelDB persistence","persist Node.js data across restarts","local persistent key-value database"]
slug: /features/persistent-storage/
sidebar_position: 2
---

A local SSDiskDB client writes records to a LevelDB directory instead of keeping the entire database solely in JavaScript memory. Reopening the same directory lets an application read records left by a previous orderly shutdown.

## How it works {#how-it-works}

Choose a stable storage path, open it with `connect`, use the client API, and close it during shutdown. Persistence is local to that directory; a container deployment must mount a persistent volume at the configured path if data must survive container replacement.

## Example {#example}

```js
const db = await connect({ storagePath: "./data/app-db" });
try {
  await db.set("settings:theme", "dark");
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

Persistence alone does not provide replication or high availability; schedule [backups](/features/backup-restore/) and copy them off the host. Do not have independent processes write to the same LevelDB directory. Validate recovery and backup procedures for the deployment rather than treating process restart as a backup strategy.

## Frequently asked questions {#faq}

### Will data survive a Node.js process restart? {#faq-1}

Records are stored in LevelDB and are available when the same database directory is reopened, assuming the storage remains intact.

### Does persistence mean SSDiskDB is a distributed database? {#faq-2}

No. The current storage engine is embedded and single-process-owned.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [Run SSDiskDB with Docker Compose](/guides/how-to-run-ssdiskdb-with-docker/)
- [SSDiskDB Architecture](/architecture/)
