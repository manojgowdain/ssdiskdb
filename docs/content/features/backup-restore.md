---
title: "Backup and Restore for SSDiskDB Databases"
description: "Point-in-time SSDiskDB backups while serving traffic: gzip and AES-256-GCM, verified restores with a safety copy, schedules, S3 copies and JSON Lines export."
keywords: ["SSDiskDB backup","LevelDB backup Node.js","encrypted database backup","restore key-value database","scheduled backups retention","backup to S3","export import JSON Lines"]
slug: /features/backup-restore/
sidebar_position: 3
---

SSDiskDB takes full, consistent backups while applications keep reading and writing. A backup is one `.ssdbak` file: compressed, optionally encrypted, and checked as a whole before it is ever restored.

There are two ways to work with backups:

| | Managed backups | Backup files |
| --- | --- | --- |
| Used from | The [dashboard's Backups page](/dashboard/#backups) or `ssdiskdb backups` | `ssdiskdb backup`, `restore` and `verify`, or `db.backup()` and `db.restore()` in code |
| Where files go | The server's backups folder (`<database folder>/backups`) | Any path you give |
| Safety copy before a restore | Yes, `before-restore-*` | No |
| Schedule and retention | Set in the dashboard or with `backups schedule`, changeable while running | Fixed when the server starts (`--backup-dir`, `--backup-interval`) or in `connect()` |
| Copies in S3, R2, B2 and others | Yes | No |

Most people want managed backups: the step-by-step guide is [Back up to S3, R2 or B2](/guides/backup-to-s3/). This page explains how backups work and the file-based commands.

## How backups stay consistent {#consistency}

A backup reads the database through one LevelDB iterator. LevelDB pins an iterator to the snapshot that existed when it was created, so the backup is a single point in time even while writes continue. Live database files are never copied. Derived indexes (TTL and sorted-set index rows) are not stored; restore rebuilds them. Records that have already expired are skipped.

A backup holds keys, values and their expiry. Dashboard accounts, allowed servers and the bucket connection live in a separate settings file and are not part of it.

## Managed backups {#managed}

The server keeps managed backups in the `backups` folder inside its database folder (or in the `--backup-dir` folder if it was started with one). File names say where a backup came from:

| Name | Made by |
| --- | --- |
| `ssdiskdb-<time>.ssdbak` | Taken by hand: **Back up now**, or `ssdiskdb backups create` |
| `auto-<time>.ssdbak` | The schedule |
| `before-restore-<time>.ssdbak` | A restore, just before it changed anything |

```bash
ssdiskdb backups                          # list backups here and in the bucket
ssdiskdb backups create [--encrypt] [--upload]
ssdiskdb backups restore <name> --yes [--merge]
ssdiskdb backups schedule --every 1440 --keep 7 [--upload]
ssdiskdb backups connect --endpoint <url> --region <region> --bucket <name> [--folder <path>]
```

What managed backups add:

- **A safety backup before every restore.** The current data is saved as `before-restore-<time>.ssdbak` first. When the backup being restored is encrypted, the safety backup is encrypted with the same passphrase. If the restore was a mistake, restore the safety backup.
- **A schedule you can change while the server runs**, from every 5 minutes to once a year, keeping the newest N scheduled backups. Retention deletes only `auto-*` files: backups taken by hand and safety backups are never deleted for you.
- **Copies in object storage**: AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces, Wasabi, MinIO and other S3-compatible services. The keys are tested by writing, listing and deleting a test file before they are saved, and the secret is never shown again.
- **Downloads and uploads** of backup files through the dashboard.

Only one backup task (create, upload, fetch, delete, restore) runs at a time. All of this is covered step by step in [Back up to S3, R2 or B2](/guides/backup-to-s3/).

## Back up to a file {#backup}

```js
await db.backup("./backups/2026-12-14.ssdbak");                             // gzip
await db.backup("./backups/secure.ssdbak", { passphrase: process.env.BACKUP_PASSPHRASE }); // gzip + AES-256-GCM
```

```bash
npx ssdiskdb backup ./backups/today.ssdbak --path ./data
SSDISKDB_BACKUP_PASSPHRASE=… npx ssdiskdb backup ./backups/today.ssdbak --encrypt --path ./data
```

The file is written to a temporary name, fsynced and renamed, so a crash never leaves a half-written backup under the final name. Encryption uses AES-256-GCM with a key derived from the passphrase by scrypt (or a 32-byte Buffer used as the key). The CLI takes passphrases only from `SSDISKDB_BACKUP_PASSPHRASE` or `--passphrase-file`, never from the command line. When `ssdiskdb start` is running on the folder, CLI backups are taken by that process.

Keep the passphrase somewhere safe: it is not stored anywhere, and an encrypted backup cannot be read without it.

## Verify {#verify}

```bash
npx ssdiskdb verify ./backups/today.ssdbak
```

Every backup carries the SHA-256 of its body, its record count and (if encrypted) the GCM authentication tag. Without the passphrase, verification checks the SHA-256 only; with it, every record is decrypted, authenticated, decompressed and parsed. A file uploaded through the dashboard is checked the same way before it is listed.

## Restore {#restore}

```js
await db.restore("./backups/today.ssdbak", { passphrase, mode: "replace" }); // or mode: "merge"
```

```bash
npx ssdiskdb restore ./backups/today.ssdbak --yes --path ./data          # replace
npx ssdiskdb restore ./backups/today.ssdbak --merge --yes --path ./data  # keep keys not in the backup
```

The whole file is verified first. A corrupt, truncated or tampered backup, or a wrong passphrase, is rejected before any data changes. While the restore writes, client writes are rejected with a `READONLY` error (writes already in progress finish first); reads keep working. `replace` deletes all data, then restores; `merge` overwrites only the keys in the backup. Restore is refused while the database is in read-only mode.

`ssdiskdb restore` and `db.restore()` do not take a safety copy first. Take a backup yourself before restoring, or use `ssdiskdb backups restore`, which does.

## Fixed schedule at start-up {#schedule}

A server can also be started with a fixed schedule. It writes backups to the folder you give and keeps them according to the retention policy:

```js
const db = await connect({
  storagePath: "./data",
  backup: { directory: "./backups", intervalMs: 6 * 3_600_000, retain: { count: 14, maxAgeMs: 30 * 86_400_000 }, passphrase }
});
db.backupStatus(); // { lastBackup, lastError, ... }
```

```bash
npx ssdiskdb start --backup-dir ./backups --backup-interval 360 --backup-keep 14
```

Backups never overlap. After each successful backup, files beyond the retention policy are deleted (the new one never is; files that cannot be parsed are left alone). Failures are logged and reported by `backupStatus()` and `ssdiskdb info`. While a fixed schedule is set, the dashboard and `ssdiskdb backups schedule` cannot change it; start the server without these options to manage the schedule from there instead.

## Export and import {#export}

```bash
npx ssdiskdb export ./data.jsonl --path ./data
npx ssdiskdb import ./data.jsonl --yes --path ./other   # merge; --replace to replace
```

Exports are JSON Lines meant for people and other tools:

```json
{"type":"hash","key":"user:1","field":"name","value":"Ada","expiresAt":1797206400000}
```

Imports validate every line before writing anything.

## Crash recovery {#recovery}

LevelDB replays its write-ahead log on open, so an abnormal shutdown needs no action: every acknowledged write batch is either fully present or absent (see [durability](/architecture/storage-durability/)). If LevelDB reports corruption, stop the server and run `ssdiskdb repair --path ./data`, then `ssdiskdb check --repair` to rebuild indexes, or restore the last backup.

## Not available {#limitations}

**Incremental backups** are not available: the LevelDB binding does not expose sequence numbers or the write-ahead log, so there is no safe change feed to back up from. Every backup is a full backup (compressed). This is planned together with replication.

One upload to object storage holds at most 5 GB. For a larger backup, download the file and upload it with your provider's own tool.

## Related documentation {#related}

- [Back up to S3, R2 or B2](/guides/backup-to-s3/)
- [Dashboard: Backups page](/dashboard/#backups)
- [CLI reference](/cli/#backups)
- [Storage, durability and integrity](/architecture/storage-durability/)
- [Run SSDiskDB in the background](/guides/run-in-background/)
