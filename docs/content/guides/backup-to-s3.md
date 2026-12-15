---
title: "Back Up SSDiskDB to S3, R2, B2 or MinIO"
description: "Take, schedule, encrypt and restore SSDiskDB backups, and keep copies in AWS S3, Cloudflare R2, Backblaze B2, Spaces, Wasabi or MinIO with least-privilege keys."
keywords: ["SSDiskDB backup to S3","SSDiskDB Cloudflare R2 backup","Backblaze B2 database backup","S3-compatible backup Node.js database","schedule database backups","encrypted backup passphrase","restore SSDiskDB backup","IAM policy for backups"]
slug: /guides/backup-to-s3/
sidebar_position: 4
---

This guide walks through backups the way most people use them: take one, put a copy somewhere other than the server, take them on a schedule, and restore one when you need it. You can do everything in the [dashboard](/dashboard/#backups) or with `ssdiskdb backups` in a terminal. Both work on the same backups folder and the same settings, and you can mix them.

How a backup is made, and what is inside the file, is explained in [Backup and restore](/features/backup-restore/).

## Before you start {#before}

- Backups are managed by the server that owns the database: `ssdiskdb start` or the [background service](/guides/run-in-background/). In the dashboard, the Backups page is for the **admin** account.
- The terminal commands find the database through `--path <folder>`. With a background service installed you can leave `--path` out (see [Where things are](/guides/run-in-background/#files)). When the server is running, the commands are carried out by it; when it is not, the CLI opens the folder itself.
- Scheduled backups run only while the server runs.

## Where backups are kept {#where}

Backups are stored on the server in the `backups` folder inside the database folder, for example `~/.ssdiskdb/data/backups` for the background service. The Backups page shows the exact folder under the list, and `ssdiskdb backups` prints it on the first line. (If the server was started with `--backup-dir`, that folder is used instead.)

Each backup is one file ending in `.ssdbak`. Its name says where it came from:

| Name | Made by | Deleted by the schedule? |
| --- | --- | --- |
| `ssdiskdb-<time>.ssdbak` | You, with **Back up now** or `ssdiskdb backups create` | Never |
| `auto-<time>.ssdbak` | The schedule | Yes, beyond the number you keep |
| `before-restore-<time>.ssdbak` | A restore, just before it changes anything | Never |
| any other name | A file you added | Never |

`<time>` is the time in UTC, such as `20261215T124536717Z`.

A backup on the same disk as the database does not help if that disk fails. Keep a copy elsewhere: [download it](#download) or [connect a bucket](#connect).

## Take a backup {#create}

In the dashboard: **Backups**, then **Back up now**, then **Back up**. Applications keep reading and writing while it runs; the backup holds the data exactly as it was when it started.

In a terminal:

```bash
ssdiskdb backups create
```

```text
Backup ssdiskdb-20261215T124536717Z.ssdbak: 5 records, 485 B
```

Add `--upload` to also copy it to the connected bucket. Only one backup task runs at a time; a second one gets "Please wait: …" until the first is done.

### Encrypt it with a passphrase {#encrypt}

An encrypted backup can only be read with its passphrase. SSDiskDB does not keep the passphrase anywhere, so write it down in your password manager: **without it, nobody can restore the backup**.

- Dashboard: tick **Encrypt it with a passphrase**, and type the passphrase twice (8 characters or more).
- Terminal: the passphrase comes from the environment variable `SSDISKDB_BACKUP_PASSPHRASE` or from a file, never from the command line, where other users could see it:

```bash
printf '%s\n' 'a-long-passphrase' > ~/.ssdiskdb-passphrase && chmod 600 ~/.ssdiskdb-passphrase
ssdiskdb backups create --encrypt --passphrase-file ~/.ssdiskdb-passphrase
```

Without a passphrase, `--encrypt` stops with `--encrypt needs a passphrase: set SSDISKDB_BACKUP_PASSPHRASE or pass --passphrase-file <file>`.

Scheduled backups are encrypted when the **server** has `SSDISKDB_BACKUP_PASSPHRASE` in its environment. For the background service, put it in an environment file (see [Options](/guides/run-in-background/#options)). The Schedule panel tells you whether scheduled backups are encrypted.

## See your backups {#list}

The **Your backups** list in the dashboard shows every backup on the server and in your bucket, newest first, with the date, how it was made, the number of records, whether it is encrypted, its size, and where its copies are ("This server", "Bucket" or both). A file that cannot be read is marked "This file can't be used" with the reason.

In a terminal:

```bash
ssdiskdb backups
```

From a test run with a local test bucket (the folder is shortened):

```text
Backups in <database folder>/backups and test-bucket (127.0.0.1:18730)

  ssdiskdb-20261215T124619388Z.ssdbak      485 B  here + storage
  auto-20261215T124554844Z.ssdbak      485 B  here
  before-restore-20261215T124547517Z.ssdbak      499 B  here
  before-restore-20261215T124546336Z.ssdbak      639 B  here  (encrypted)
  ssdiskdb-20261215T124537396Z.ssdbak      625 B  here  (encrypted)
  ssdiskdb-20261215T124536717Z.ssdbak      485 B  here + storage

Schedule: every 5 min, keeping 2. It runs while 'ssdiskdb start' or the service runs.
Last scheduled backup: 2026-12-15T12:45:54.844Z
```

"here" is the server, "storage" is the bucket. `--json` prints the same as JSON. If the bucket does not answer, the list shows the backups on the server and the reason.

## Download and upload backup files {#download}

- **Download**: in the dashboard, each copy has a **Download** link that saves the file on your computer. In a terminal, copy the `.ssdbak` file out of the backups folder like any other file.
- **Upload**: **Add from a file…** sends a `.ssdbak` file from your computer to the server. The server checks that the file is complete (its checksum) before it lists it; an encrypted file can be checked without its passphrase. The name must end in `.ssdbak` and use only letters, digits, dots, dashes and underscores, and there must not already be a backup with that name. In a terminal, copy the file into the backups folder.

A backup file can be restored on another server, for example to move a database.

## Restore a backup {#restore}

Restoring changes your data, so SSDiskDB first saves what you have now as a **safety backup** named `before-restore-<time>.ssdbak`. If the restore was a mistake, restore the safety backup.

In the dashboard:

1. Choose **Restore…** next to the backup.
2. Pick what happens to the data you have now:
   - **Replace it**: every key is deleted, then the backup is loaded. You end up with exactly what is in the backup. Type `replace` to confirm.
   - **Merge into it**: keys from the backup overwrite keys with the same name; all other keys stay.
3. For an encrypted backup, type its passphrase. (For a backup that is only in the bucket, the page cannot know yet whether it is encrypted, so it asks for a passphrase "if this backup is encrypted".)
4. Choose **Replace all data** or **Merge backup**.

The message at the end says how many records were restored, how many had expired since and were left out, and the name of the safety backup.

In a terminal:

```bash
ssdiskdb backups restore ssdiskdb-20261215T124536717Z.ssdbak --yes            # replace
ssdiskdb backups restore ssdiskdb-20261215T124536717Z.ssdbak --yes --merge    # merge
ssdiskdb backups restore ssdiskdb-20261215T124537396Z.ssdbak --yes --passphrase-file ~/.ssdiskdb-passphrase
```

```text
Restored 5 records (merge). The data from before is in before-restore-20261215T124546336Z.ssdbak
```

Without `--yes` the command stops and says what it would do, for example `This replaces all current data with <name>. Add --yes to confirm.` An encrypted backup without a passphrase is refused with `This backup is encrypted. Enter its passphrase.` before anything changes.

What else to know:

- If the backup is only in the bucket, it is first copied to the server, then restored.
- The whole file is checked before any data changes. A damaged file or a wrong passphrase stops the restore, and your data stays as it was.
- **The safety backup is encrypted with the same passphrase** when the backup you restore is encrypted. When you restore an unencrypted backup, the safety backup is not encrypted.
- While the restore writes, applications can read but their writes are refused with a `READONLY` error. A restore is refused while the database is in read-only mode.
- A backup holds keys, values and their expiry. Accounts, allowed servers and the bucket connection are not part of it, so a restore does not change who can sign in.

## Schedule backups {#schedule}

In the dashboard, the **Schedule** panel:

1. Tick **Take backups automatically**.
2. Choose **How often**: every hour, 6 hours, 12 hours, day or week, or **Another interval** in minutes (5 or more).
3. Choose **Backups to keep** (1 to 1000).
4. Tick **Also copy each one to my bucket** if a bucket is connected.
5. Choose **Save schedule**.

In a terminal:

```bash
ssdiskdb backups schedule --every 360 --keep 14            # every 6 hours, keep 14
ssdiskdb backups schedule --every 1440 --keep 7 --upload   # daily, also copied to the bucket
ssdiskdb backups schedule --off
```

It answers `Backing up every <minutes> min, keeping <n>, while the server runs.`

How the schedule behaves:

- The first backup is taken right away when no scheduled backup has run before. After that, one every interval. If the server was off when a backup was due, it is taken as soon as the server starts.
- **Retention deletes only scheduled backups** (`auto-*`). After each scheduled backup, the oldest `auto-*` files beyond the number you keep are deleted, on the server and, with uploading on, in the bucket separately. Backups you take by hand, safety backups and files you added are never deleted for you.
- `schedule` sets every setting at once: `--upload` is off unless you pass it, and `--keep` keeps its current value if you leave it out.
- If a scheduled backup fails, the Schedule panel and `ssdiskdb backups` show the error, and the server log has a line starting with `[SSDiskDB] Scheduled backup failed:`.
- A server started with `--backup-dir` and `--backup-interval` has its own fixed schedule. Then the dashboard and `backups schedule` refuse to change it; start the server without those options to manage the schedule here.

## Connect object storage {#connect}

A bucket keeps copies of your backups away from the server. SSDiskDB works with any service that speaks the S3 protocol. It signs requests itself (AWS Signature Version 4) and addresses the bucket by path, so no extra software is needed.

### What you need {#connect-values}

| Service | Endpoint | Region | Keys |
| --- | --- | --- | --- |
| AWS S3 | `https://s3.<region>.amazonaws.com` | The bucket's region, such as `eu-west-1` | An IAM access key ([policy below](#aws-policy)) |
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` | `auto` | An R2 API token ([steps below](#r2-token)) |
| Backblaze B2 | `https://s3.<region>.backblazeb2.com` | The middle of the bucket's endpoint, such as `us-west-004` | An application key: its keyID is the access key ID. The master key does not work. |
| DigitalOcean Spaces | `https://<region>.digitaloceanspaces.com` | The Space's region, such as `fra1` or `nyc3` | A Spaces access key, created on the API page of the DigitalOcean console |
| Wasabi | `https://s3.<region>.wasabisys.com` | The bucket's region, such as `eu-central-1` | An access key, created under Access Keys in the Wasabi console |
| MinIO | `http://localhost:9000`, or your MinIO address | `us-east-1` unless you configured another | A MinIO access key |

Also choose:

- **Bucket**: the bucket's name. Create it first in your provider's console; SSDiskDB does not create buckets.
- **Folder** (optional): a folder inside the bucket, such as `ssdiskdb/production`, so several servers can share one bucket.

The endpoint is the service's address only: without the bucket name and without a path. It must start with `https://`; `http://` is accepted for a service on your own private network, such as MinIO.

### The permissions the keys need {#permissions}

Give the keys as little as possible: on this bucket (and folder) only, they need to **list** the bucket and to **put, get and delete** objects. They do not need to create or delete buckets or change settings.

#### Example AWS IAM policy {#aws-policy}

Replace `my-backups` with your bucket and `ssdiskdb/production` with your folder (or remove the folder parts if you use the top level):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListTheBackupFolder",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::my-backups",
      "Condition": { "StringLike": { "s3:prefix": ["ssdiskdb/production/*"] } }
    },
    {
      "Sid": "ReadWriteDeleteBackups",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::my-backups/ssdiskdb/production/*"
    }
  ]
}
```

Attach it to an IAM user (or role) used only for SSDiskDB, and create an access key for that user. Turning on S3 versioning or Object Lock on the bucket gives you a further safety net against deletion.

#### Make a Cloudflare R2 API token {#r2-token}

1. In the Cloudflare dashboard, open **R2** and create the bucket if you have not.
2. Note the **Account ID** shown on the R2 overview page. The endpoint is `https://<account-id>.r2.cloudflarestorage.com`.
3. Open **Manage R2 API Tokens** and create an API token with the **Object Read & Write** permission, limited to this bucket.
4. Cloudflare shows an **Access Key ID** and a **Secret Access Key**. Copy both now; the secret is shown only once.

Use `auto` as the region. (Cloudflare may rename menu items; the token needs object read and write on the bucket.)

### Connect in the dashboard {#connect-dashboard}

1. On the **Backups** page, in **Your bucket**, choose **Connect a bucket**.
2. Pick the **Service**. For AWS, B2, Spaces and Wasabi, type the region; for R2, the account ID. The page builds the address and shows it. For MinIO or another service, choose "MinIO or another S3-compatible service" and type the address and region.
3. Type the **Bucket**, the optional **Folder**, the **Access key ID** and the **Secret access key**.
4. Choose **Test and connect**.

SSDiskDB then **tests the keys**: it writes a small file named `ssdiskdb-connection-test-<time>.txt` to the bucket folder, lists the folder, and deletes the file. Only when all three work is the connection saved, with the message "A test file was written, listed and deleted." If one step fails, nothing is saved and the page shows what the service answered, for example:

| Message | Meaning |
| --- | --- |
| `The bucket … does not exist` | Check the bucket name and the endpoint. |
| `The access key ID is not valid` | Check the access key ID. |
| `The secret access key is wrong` | Paste the secret again. |
| `These keys are not allowed to do that in this bucket` | The keys lack one of the [permissions](#permissions). |
| `This server's clock is wrong` | Set the server's clock; signed requests depend on it. |
| `… answered 301 … Check the region and endpoint` | The region does not match the bucket. |
| `Endpoint must not include the bucket or a path` | Remove the bucket name from the address. |

### Connect in a terminal {#connect-cli}

The keys are read from the environment variables `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, never from the command line:

```bash
read -r -p "Access key ID: " AWS_ACCESS_KEY_ID
read -r -s -p "Secret access key: " AWS_SECRET_ACCESS_KEY; echo
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY

ssdiskdb backups connect --endpoint https://s3.eu-west-1.amazonaws.com \
  --region eu-west-1 --bucket my-backups --folder ssdiskdb/production
```

It answers `Connected to <bucket>. The keys can write, list and delete.`

In PowerShell, set them with `$env:AWS_ACCESS_KEY_ID = "…"` and `$env:AWS_SECRET_ACCESS_KEY = "…"` in the same window. More examples:

```bash
# Cloudflare R2
ssdiskdb backups connect --endpoint https://<account-id>.r2.cloudflarestorage.com --region auto --bucket my-backups
# Backblaze B2
ssdiskdb backups connect --endpoint https://s3.us-west-004.backblazeb2.com --region us-west-004 --bucket my-backups
# MinIO on the same machine
ssdiskdb backups connect --endpoint http://localhost:9000 --region us-east-1 --bucket my-backups
```

The same test (write, list, delete) runs before the connection is saved.

### How the keys are kept {#secret}

The access key ID and the secret are stored **on the server**, in the database folder's settings file, and nowhere else. The secret is **never shown again**: not in the dashboard, not in `ssdiskdb backups --json`. Anyone who can read the database folder on the server can read the keys, which is one more reason to give them only the [permissions](#permissions) above.

To change the connection, choose **Change** in the dashboard. If you keep the same endpoint and access key ID, you can leave the secret empty to keep the stored one.

**Disconnect** (or `ssdiskdb backups disconnect`) makes the server forget the address and the keys, and turns off uploading in the schedule. Backups already in the bucket stay there.

## Copy backups between the server and the bucket {#copy}

| Task | Dashboard | Terminal |
| --- | --- | --- |
| Copy a backup to the bucket | **Copy to bucket** | `ssdiskdb backups upload <name>` |
| Copy a backup from the bucket to the server | **Copy to server** | `ssdiskdb backups fetch <name>` |
| Delete the copy on the server | **Delete** next to "This server" | `ssdiskdb backups delete <name> --yes` |
| Delete the copy in the bucket | **Delete** next to "Bucket" | `ssdiskdb backups delete <name> --yes --remote` |

Deleting one copy leaves the other. One upload can hold at most 5 GB; for a larger backup, download it and use your provider's own upload tool.

## Frequently asked questions {#faq}

### Does a backup stop my application? {#faq-downtime}

No. Applications keep reading and writing while a backup is taken. Only a restore refuses writes, for as long as it runs.

### I lost the passphrase of an encrypted backup. Can it be recovered? {#faq-passphrase}

No. The passphrase is not stored anywhere, and the backup cannot be read without it.

### Can I use Google Cloud Storage? {#faq-gcs}

Its S3-compatible XML API with HMAC keys should work through "MinIO or another S3-compatible service" (endpoint `https://storage.googleapis.com`), but it has not been tested with SSDiskDB.

### Can two servers share one bucket? {#faq-shared-bucket}

Yes, give each server its own **Folder**. Retention only looks at `auto-*` files in its own folder.

## Related documentation {#related}

- [Backup and restore](/features/backup-restore/)
- [Dashboard: Backups page](/dashboard/#backups)
- [CLI reference](/cli/#backups)
- [Run SSDiskDB in the background](/guides/run-in-background/)
- [Storage, durability and integrity](/architecture/storage-durability/)
