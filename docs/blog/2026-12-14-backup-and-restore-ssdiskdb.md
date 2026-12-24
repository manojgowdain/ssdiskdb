---
slug: backup-and-restore-ssdiskdb
title: "Back Up and Restore a LevelDB Database Safely in Node.js"
description: "Take consistent backups of a running SSDiskDB (LevelDB) database, encrypt and verify them, restore safely, schedule retention and export data as JSON Lines."
keywords: ["LevelDB backup", "Node.js database backup", "encrypted database backup", "restore key-value database", "scheduled backups Node.js"]
tags: [operations, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

Copying a live LevelDB folder is not a backup: files change while you copy them, and the copy can be inconsistent or unopenable. SSDiskDB takes backups through a LevelDB snapshot instead, so they are consistent while the database keeps serving traffic, and it verifies them before restoring.

<!-- truncate -->

## The problem {#problem}

A database you cannot restore is a database you will eventually lose. Backups must be consistent (one point in time), protected (encrypted at rest elsewhere), verifiable, and restorable without guesswork.

## How it works {#how}

- One LevelDB iterator reads every live record. LevelDB pins an iterator to the snapshot at its creation, so concurrent writes are not mixed in.
- Records stream through gzip and, with a passphrase, AES-256-GCM (key derived with scrypt), into a temporary file that is fsynced and renamed.
- The file carries a SHA-256 checksum, a record count and the encryption tag. Restore verifies all of it **before** changing any data, then blocks client writes while it applies the backup.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("customer:1", { name: "Ada" });
await db.zset("ranking", "ada", 10);

const passphrase = "correct horse battery staple"; // load from a secret store in real code
const backup = await db.backup("./backups/nightly.ssdbak", { passphrase });
console.log(backup.records, backup.encrypted, backup.compressed);

await db.set("customer:1", { name: "changed by mistake" });
const restored = await db.restore("./backups/nightly.ssdbak", { passphrase }); // replace mode
console.log(restored.restored, await db.get("customer:1"));

await db.restore("./backups/nightly.ssdbak", { passphrase: "wrong" }).catch((error) => console.log(error.message));
await db.close();
```

```text output
2 true true
2 { name: 'Ada' }
Backup verification failed: Backup could not be decrypted: wrong passphrase or the file was modified
```

From the command line (the passphrase comes from an environment variable, never an argument):

```bash
export SSDISKDB_BACKUP_PASSPHRASE='…'
npx ssdiskdb backup ./backups/today.ssdbak --encrypt --path ./data
npx ssdiskdb verify ./backups/today.ssdbak
npx ssdiskdb restore ./backups/today.ssdbak --yes --path ./data
```

### Scheduled backups with retention

```bash
npx ssdiskdb start --path ./data --backup-dir ./backups --backup-interval 360 --backup-keep 14
```

Every six hours, keeping the newest 14 (encrypted when `SSDISKDB_BACKUP_PASSPHRASE` is set).

### Export for other tools

`npx ssdiskdb export data.jsonl` writes one readable JSON object per record (`{"type":"hash","key":"user:1","field":"name","value":"Ada"}`); `import` reads it back after validating every line.

## Use cases {#use-cases}

Nightly off-site backups, pre-upgrade snapshots, cloning production data into staging, moving a database between hosts.

## Advantages {#advantages}

Consistent without stopping the server, encrypted and authenticated, verified before restore, and scheduled with retention built in.

## Limitations and considerations {#limitations}

- Full backups only; incremental backups are not available on the current LevelDB binding.
- Copy backups off the machine (object storage, another host): a backup on the same disk does not survive the disk.
- Test restores regularly.

## Performance considerations {#performance}

About 30,000 records per second for an encrypted, compressed backup and 23,000 for a restore on an NVMe laptop ([performance](/performance/)). Backups read through LevelDB, so they add read load while running.

## FAQ {#faq}

### Can I back up while the application is writing?

Yes. The backup contains exactly the data at the moment it started.

### What happens if the backup file is corrupted?

`verify` and `restore` detect it (checksum, record count, encryption tag) and nothing is changed.

## Related {#related}

- [Backup and restore documentation](/features/backup-restore/)
- [Production configuration](/blog/ssdiskdb-production-configuration/)
- [Storage, durability and integrity](/architecture/storage-durability/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
