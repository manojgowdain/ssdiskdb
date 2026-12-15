---
title: "How SSDiskDB Uses LevelDB for Storage"
description: "Why SSDiskDB is built on LevelDB: sorted keys, write-ahead log, LSM-tree compaction on SSD, the key layout it uses and what the folder lock means for you."
keywords: ["LevelDB storage in SSDiskDB","LevelDB Node.js database","embedded key-value storage","disk-based JavaScript database","how SSDiskDB stores data in LevelDB","LevelDB storage directory for Node.js"]
slug: /features/leveldb-storage/
sidebar_position: 1
---

SSDiskDB uses LevelDB as its on-disk key-value engine. It is an embedded database opened by the Node.js application, not a separate Redis server or a SQLite wrapper.

## How it works {#how-it-works}

The client encodes logical keys with storage-family prefixes, serializes values, and writes records to a LevelDB directory. Optional TTL metadata is accompanied by ordered index rows; selected multi-record operations use LevelDB batches. One process must own a given directory for writes.

## Example {#example}

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data/ssdiskdb" });
try {
  await db.set("user:42", { active: true });
  console.log(await db.get("user:42"));
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

LevelDB provides local persistence, not multi-node replication or shared multi-process write coordination. Some collection families rewrite a serialized value when changed. Back up data using an application-level export or filesystem procedure designed for a closed/consistent database; SSDiskDB has no built-in backup command.

## Frequently asked questions {#faq}

### Does SSDiskDB use SQLite? {#faq-1}

Not for data. Records live in LevelDB. Accounts, allowed servers and dashboard sessions live in a small SQLite file, `ssdiskdb-config.sqlite`, in the same folder, so the CLI can manage them while the server runs.

### Can two services open the same data directory? {#faq-2}

No. Treat the directory as owned by one process and share access through a supported server transport.

## Related documentation {#related}

- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [SSDiskDB Architecture](/architecture/)
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
