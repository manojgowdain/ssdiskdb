---
title: "Back Up and Restore SSDiskDB 0.5 in Node.js"
description: "Back up an SSDiskDB 0.5 database while your Node.js program uses it, encrypt and check the file, restore it, and make backups on a schedule or in S3."
keywords: ["SSDiskDB 0.5 backup", "LevelDB backup Node.js", "restore SSDiskDB"]
slug: /legacy/backup/
sidebar_label: "Backups"
sidebar_position: 7
---

A backup is one file with all the data at one moment. Your program can keep reading and writing. Dashboard accounts and API keys are not in it.

**Never copy the folder while a program has it open.** The copy can be broken.

## Back up and restore {#backup}

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("user:1", "Asha");
await db.backup("./today.ssdbak", { passphrase: "a long secret" }); // encrypted

await db.set("user:1", "changed by mistake");
await db.restore("./today.ssdbak", { passphrase: "a long secret" });
console.log(await db.get("user:1"));
await db.close();
```

```text output
Asha
```

`restore` **replaces all data**. With `{ mode: "merge" }` it only writes the keys in the backup and keeps the others. Without the passphrase, an encrypted backup cannot be opened.

## From the command line {#cli}

```bash
npx ssdiskdb backup today.ssdbak --path ./data
npx ssdiskdb verify today.ssdbak
npx ssdiskdb restore today.ssdbak --yes --path ./data
```

To encrypt, set `SSDISKDB_BACKUP_PASSPHRASE` and add `--encrypt` to `backup`.

## On a schedule {#schedule}

In your program:

```js
const db = new SSDiskDB("./data", {
  backup: { directory: "./backups", intervalMs: 24 * 60 * 60_000 }, // every day
});
```

On a server, `backups` keeps the newest ones and can copy them to S3 or a service like it:

```bash
npx ssdiskdb backups schedule --every 1440 --keep 7 --path ./data
npx ssdiskdb backups list --path ./data
npx ssdiskdb backups --help      # S3, R2, B2 and MinIO
```

## Readable files {#export}

`db.exportData("./data.jsonl")` writes one JSON line for each record, and `db.importData("./data.jsonl")` reads them back.
