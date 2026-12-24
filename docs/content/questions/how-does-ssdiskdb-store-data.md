---
title: "How Does SSDiskDB Store Data on Disk?"
description: "SSDiskDB stores each key as a LevelDB record with an expiry header, hashes and sorted sets as one record per field, and accounts in a small SQLite file."
keywords: ["how SSDiskDB stores data","SSDiskDB LevelDB storage","Node.js persistent key-value records","embedded database file format","where SSDiskDB data is stored","does SSDiskDB store data in SQLite"]
slug: /questions/how-does-ssdiskdb-store-data/
sidebar_position: 5
---

SSDiskDB stores records in LevelDB, a storage engine made by Google. Versions 0.5 and [1.0](/ssdiskdb-1-0/) use the same files. The configured database path identifies the local storage directory; it is not a SQLite database file or a Redis RDB/AOF directory. Accounts, allowed servers and dashboard sessions are kept apart from the data, in `ssdiskdb-config.sqlite` inside that directory.

## How it works {#how-it-works}

The client encodes records and storage-family keys. TTL records include expiration metadata and ordered index entries; optional cache entries remain in process memory. The application process should close the database cleanly and own its write directory.

## Limitations and trade-offs {#limitations}

There is no distributed replication; consistent [backups](/features/backup-restore/) are built in. Do not let separate processes concurrently open the same write directory, and do not assume Redis persistence files can be opened as SSDiskDB data.

## Frequently asked questions {#faq}

### Where is the data stored? {#faq-1}

In the LevelDB directory selected through the local connection options.

### Is data stored only in RAM? {#faq-2}

No. LevelDB is the persistent store; the optional cache is bounded process-local memory.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [SSDiskDB Architecture](/architecture/)
