---
title: "Durability, Integrity and Repair in SSDiskDB"
description: "SSDiskDB durability modes and what survives crashes and power loss, plus read-only mode, health and integrity checks, LevelDB repair, compaction and tuning."
keywords: ["SSDiskDB durability","LevelDB fsync sync writes","database crash recovery","LevelDB repair","key-value integrity check","read-only database mode"]
slug: /architecture/storage-durability/
sidebar_position: 2
---

LevelDB is the authoritative store. Every write goes to LevelDB's write-ahead log before it is acknowledged; the in-memory cache only ever holds copies.

## Durability {#durability}

```js
const db = await connect({ storagePath: "./data", storage: { durability: "sync" } });
```

```bash
npx ssdiskdb start --durability sync
```

| Failure | `durability: "async"` (default) | `durability: "sync"` |
| --- | --- | --- |
| Node.js process crash or kill | Every acknowledged write survives | Every acknowledged write survives |
| Operating-system crash | The most recent writes (still in the OS page cache) can be lost | Every acknowledged write survives |
| Power loss | Same as OS crash | Survives if the disk honours flush requests (no volatile write cache that ignores flushes) |
| Partial writes | Never: a write batch is recovered fully or not at all | Same |

`sync` fsyncs on every write and is much slower; use it when losing the last second of writes after a power cut is unacceptable. In both modes `atomic()`, `batch()`, `mset()` and `hmset()` are all-or-nothing after recovery.

## Read-only mode {#read-only}

```js
await db.setReadOnly(true, "maintenance window");
```

```bash
npx ssdiskdb start --read-only            # from the start
npx ssdiskdb readonly on --path ./data    # on a running server
```

Every client write (every transport, including the Redis protocol) is rejected with `READONLY Write rejected: <reason>`; reads continue. Background TTL cleanup keeps running, so keys still expire. The database also rejects writes while a restore or import runs.

## Health {#health}

`db.health()` and `npx ssdiskdb health` report:

- **storage:** LevelDB is open and answers a read (with its latency);
- **disk:** free space on the volume against `storage.minFreeBytes` (default 256 MiB);
- **ttl:** the cleanup worker is running;
- **writable:** whether writes are accepted, and why not.

Status is `error` when storage fails, `degraded` for low disk space or a stopped TTL worker, otherwise `ok`. The dashboard's public `GET /health` returns only the status (HTTP 503 for `error`).

## Integrity checks and repair {#integrity}

```bash
npx ssdiskdb check --path ./data            # report
npx ssdiskdb check --repair --path ./data   # also rebuild TTL and sorted-set index rows
```

The check scans every key: records must decode; every record with an expiry needs its TTL index row; every sorted-set member needs its score index row and every index row its member. LevelDB verifies block checksums while reading, so a corrupt table file appears as an engine error. With `--repair`, each fix re-checks the record under its key lock, so it is safe on a running server.

If LevelDB itself cannot open the database, stop the server and run `npx ssdiskdb repair --path ./data` (LevelDB's `RepairDB`), then `check --repair`. Repair can drop data from damaged files; keep a backup.

## Compaction and tuning {#tuning}

`db.compact()` / `npx ssdiskdb compact` compacts the whole key range to reclaim space after large deletes. LevelDB also compacts automatically. Compaction statistics appear in `ssdiskdb info` (`leveldb.compactionStats`, files per level).

```js
storage: { cacheSize: 64 << 20, writeBufferSize: 16 << 20, blockSize: 4096, maxOpenFiles: 1000, maxFileSize: 4 << 20, compression: true }
```

These are passed to LevelDB when the database opens; the defaults suit most workloads.

## Format versions {#versions}

Storage-format changes are applied once on open and recorded with `config:format:*` markers inside LevelDB, so they never run twice. 0.5 adds the sorted-set score index (`config:format:zset_index_v1`). See the [upgrade guide](/guides/upgrade-to-0-5/).
