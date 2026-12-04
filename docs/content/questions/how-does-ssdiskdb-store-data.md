---
title: "How Does SSDiskDB Store Data?"
description: "SSDiskDB writes encoded key-value records to a local LevelDB directory, with optional TTL indexes, caching, and single-process ownership."
keywords: ["how SSDiskDB stores data","SSDiskDB LevelDB storage","Node.js persistent key-value records","embedded database file format","where SSDiskDB data is stored","does SSDiskDB store data in SQLite"]
slug: /questions/how-does-ssdiskdb-store-data/
sidebar_position: 5
---

SSDiskDB stores records in LevelDB, an embedded key-value engine. The configured database path identifies the local storage directory; it is not a SQLite database file or a Redis RDB/AOF directory. Accounts, allowed servers and dashboard sessions are kept apart from the data, in `ssdiskdb-config.sqlite` inside that directory.

## How it works {#how-it-works}

The client encodes records and storage-family keys. TTL records include expiration metadata and ordered index entries; optional cache entries remain in process memory. The application process should close the database cleanly and own its write directory.

## Limitations and trade-offs {#limitations}

The repository does not include a built-in backup/restore workflow or distributed replication. Do not let separate processes concurrently open the same write directory, and do not assume Redis persistence files can be opened as SSDiskDB data.

## Frequently asked questions {#faq}

### Where is the data stored? {#faq-1}

In the LevelDB directory selected through the local connection options.

### Is data stored only in RAM? {#faq-2}

No. LevelDB is the persistent store; the optional cache is bounded process-local memory.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [SSDiskDB Architecture](/architecture/)
