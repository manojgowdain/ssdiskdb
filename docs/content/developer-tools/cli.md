---
title: "SSDiskDB CLI: Service, Backups and Commands"
description: "Every ssdiskdb command: start the server, run it as a service, call data operations, check storage use, back up to S3, manage accounts and migrate from Redis."
keywords: ["SSDiskDB CLI","ssdiskdb command line","ssdiskdb service","ssdiskdb backups","ssdiskdb usage","how to start SSDiskDB from the command line","call an SSDiskDB API method from CLI","SSDiskDB migrate redis"]
slug: /cli/
sidebar_position: 1
---

`ssdiskdb` is the command that comes with the package. It starts the server and dashboard, runs it in the background, calls data operations, reports storage use, manages backups, accounts and allowed servers, and migrates data from Redis.

Install it globally with one of the [installers](/guides/how-to-install-ssdiskdb/) or `npm install -g @manojgowdain/ssdiskdb@0.5`, or run it from a project with `npx ssdiskdb`.

```bash
ssdiskdb --help              # every command and option
ssdiskdb service --help      # the background service
ssdiskdb backups --help      # managed backups and object storage
ssdiskdb --version           # prints: ssdiskdb <version>
```

## Commands at a glance {#overview}

| Command | What it does |
| --- | --- |
| [`start`](#start) | Starts the database, dashboard and gRPC server in this terminal, or connects to a remote server |
| [`service`](#service) | Runs the server in the background, and again after a crash or reboot |
| [`usage`](#usage) | Shows what takes up storage and when it expires |
| [`backups`](#backups) | Manages backups, their schedule and copies in S3, R2 or similar |
| [`credentials`](#accounts) | Creates or updates the dashboard admin account |
| [`server`](#accounts) | Manages the allowed servers (API keys) |
| [`subaccount`](#accounts) | Manages senior and junior dashboard accounts |
| [`db`](#data) | Lists and runs data operations |
| [`ttl`, `expire`, `persist`](#data) | Reads, sets and removes a key's expiry |
| [`scan`](#data) | Lists keys page by page |
| [`info`, `health`, `check`, `compact`, `readonly`, `repair`](#maintenance) | Maintenance |
| [`backup`, `restore`, `verify`, `export`, `import`](#backup-files) | Backup and export files at any path |
| [`migrate`](#migrate) | Copies data from Redis and verifies it |

## New in 1.0 (preview) {#preview}

The 1.0 command line is one Go program, without Node.js. You can install it alone on your own computer and work with a server elsewhere. These commands are new; they come with [1.0](/guides/install-1-0/), not with 0.5:

| Command | What it does |
| --- | --- |
| `ssdiskdb setup` | Asks a few questions, then creates your app and its key, the dashboard account and daily backups, and prints the connection address |
| `ssdiskdb doctor` | Checks the engine, disk space, who can connect, certificates, the dashboard and backups, and says how to fix each problem |
| `ssdiskdb dashboard` | Opens the dashboard in your browser, through an SSH tunnel for a server elsewhere |
| `ssdiskdb context add prod --ssh user@server` | Saves a server; every command then runs there through your SSH login |
| `ssdiskdb context add box --docker <container>` | The same for a container |
| `ssdiskdb context add shop ssdiskdb://<api-key>@<host>/shop` | Works with one application's data, using its key |
| `ssdiskdb get`, `set`, `del` | Short commands for single keys |

```text
$ ssdiskdb doctor
ok       engine     running, storage answers in 0.05 ms
ok       disk       98.0 GB free of 237.8 GB
ok       network    only programs on this machine can connect
WARNING  backups    there are none
                     fix: ssdiskdb backups schedule --every 1440 --keep 7
```

The rest of this page describes 0.5, except where it says 1.0. In 1.0 the default data folder is `~/.ssdiskdb/data` and the dashboard uses port 8970.

## Which database a command uses {#path}

Commands other than `start` work on a database folder, chosen in this order:

1. `--path <folder>`,
2. the environment variable `SSDISKDB_DATA_DIR`,
3. `./ssdb-local-db` in the current folder, if it exists,
4. otherwise the folder of the [background service](/guides/run-in-background/) named `ssdiskdb`, if one is installed,
5. otherwise `./ssdb-local-db` (created if needed).

When `ssdiskdb start` or the service is running on that folder, data and maintenance commands are **forwarded to the running server** through a channel that only accepts connections from the same computer, so you can use the CLI and the dashboard at the same time. Otherwise the CLI opens the folder itself. `--json` prints machine-readable output for most commands.

## Start the server {#start}

```bash
ssdiskdb start --path ./data
```

This opens the database, starts the dashboard on port 8971 and gRPC on port 8972, and runs until you press Ctrl+C. If there is no admin account yet, it prints a one-time setup link for the dashboard.

| Option | Environment variable | Default and meaning |
| --- | --- | --- |
| `--path <folder>` | `SSDISKDB_DATA_DIR` | `./ssdb-local-db` |
| `--port <port>` | `SSDISKDB_PORT` | `8971`: dashboard and HTTP API |
| `--grpc-port <port>` | | `8972` |
| `--host <address>` | `SSDISKDB_HOST` | `0.0.0.0` (every network interface). Use `127.0.0.1` to accept this computer only. |
| `--memory <bytes>` | `SSDISKDB_MEMORY` | 1.0 engine: the RAM budget for caches and write buffers. By default an eighth of the RAM of the machine or container, between 16 and 256 MiB. |
| `--cache <n>` | `SSDISKDB_CACHE_ENTRIES` | Most hot records kept in memory; `0` turns the value cache off. In 1.0 it is on, within `--memory`; in 0.x it is off unless this is set. |
| `--cache-policy lru\|lfu` | `SSDISKDB_CACHE_POLICY` | `lru`, with `--cache` |
| `--cache-max-bytes <n>` | `SSDISKDB_CACHE_MAX_BYTES` | Bounds the cache by approximate bytes (1.0: half of `--memory`) |
| `--block-cache-size <bytes>` | `SSDISKDB_BLOCK_CACHE_SIZE` | 1.0 engine: LevelDB's cache of table blocks (three eighths of `--memory`). Raise it when many different keys are read and the machine has RAM to spare. |
| `--write-buffer-size <bytes>` | `SSDISKDB_WRITE_BUFFER_SIZE` | 1.0 engine: LevelDB's write buffer, of which two can exist (a sixteenth of `--memory`). Larger buffers mean fewer, larger table files and a longer start after a crash. |
| `--bloom-bits-per-key <n>` | `SSDISKDB_BLOOM_BITS_PER_KEY` | 1.0 engine: Bloom filters, which skip disk reads for keys that do not exist. `10` by default (about 1.25 bytes of disk per key); `0` turns them off. Files written before that, for example by 0.5, stay readable and get filters when they are compacted. |
| `--durability async\|sync` | `SSDISKDB_DURABILITY` | `async`. `sync` waits for the disk on every write, to survive power loss. |
| `--read-only` | | Rejects every client write |
| `--resp-port <port>` | `SSDISKDB_RESP_PORT` | Off. Opens the Redis-protocol port. |
| `--resp-host <address>` | `SSDISKDB_RESP_HOST` | `127.0.0.1`. Any other address needs a password and TLS. |
| `--resp-password <pw>` | `SSDISKDB_RESP_PASSWORD` | Password for the Redis port. Prefer the environment variable. |
| `--resp-key`, `--resp-cert`, `--resp-ca <file>` | `SSDISKDB_RESP_KEY`, `_CERT`, `_CA` | TLS for the Redis port; `--resp-ca` asks clients for certificates |
| `--tls-key`, `--tls-cert <file>` | `SSDISKDB_TLS_KEY`, `SSDISKDB_TLS_CERT` | HTTPS for the dashboard and TLS for gRPC ([TLS](/security/tls/)) |
| `--backup-dir <dir>`, `--backup-interval <minutes>`, `--backup-keep <n>` | `SSDISKDB_BACKUP_DIR`, `SSDISKDB_BACKUP_INTERVAL_MINUTES`, `SSDISKDB_BACKUP_KEEP` | A fixed backup schedule ([details](/features/backup-restore/#schedule)) |
| `--secrets-key-file <file>` | `SSDISKDB_SECRETS_KEY_FILE` | Key file that encrypts the stored object storage secret; default `ssdiskdb-secrets.key` in the database folder, created when missing ([details](/guides/backup-to-s3/#secret)) |
| `--notify-keyspace-events <flags>` | `SSDISKDB_NOTIFY_KEYSPACE_EVENTS` | Publish keyspace events, like Redis' `notify-keyspace-events` (for example `KEA`; empty, the default, publishes none) ([details](/resp/#keyspace-events)) |
| | `SSDISKDB_BACKUP_PASSPHRASE` | Encrypts scheduled backups |
| | `SSDISKDB_USERNAME`, `SSDISKDB_PASSWORD` | Create the admin account on first start, if none exists |
| | `SSDISKDB_METRICS_TOKEN` | Bearer token for `GET /metrics` ([Monitoring](/monitoring/)) |

```bash
ssdiskdb start --path ./data --port 8971 --grpc-port 8972 \
  --resp-port 6380 --cache 100000 --cache-policy lfu --durability sync
```

`start` can also open the dashboard as a console for a remote server: `ssdiskdb start --remote http://host:8971 --apiKey <key> --serverId <id>`, `ssdiskdb start --grpc host:8972 --apiKey <key> --serverId <id>`, or `ssdiskdb start ssdiskdb://<api-key>@host:8971/<server-id>`.

A second `start` on a folder that is already open stops with "SSDiskDB is already running for …".

## Run in the background: `service` {#service}

```bash
ssdiskdb service install [options]   # start now, and again after a crash or reboot
ssdiskdb service status [--json]     # running? where? since when? (exit code 3 when not running)
ssdiskdb service url                 # redis://default:<password>@localhost:6379
ssdiskdb service start | stop | restart
ssdiskdb service logs [--lines <n>] [--follow]
ssdiskdb service uninstall           # removes the service; the data is kept
```

It uses systemd on Linux, launchd on macOS and a hidden start-up entry on Windows. By default the service listens on `127.0.0.1`, keeps its data in `~/.ssdiskdb/data`, and opens a Redis port (6379, or 6380 if that is taken) with a generated password. `install` accepts most `start` options plus `--no-redis`, `--env-file <file>` for secrets, and `--name <name>` (on every `service` command) to run several services. Running `install` again without options keeps the previous ones; with options, they replace the previous ones.

Everything about it is in [Run SSDiskDB in the background](/guides/run-in-background/).

## Storage use: `usage` {#usage}

```bash
ssdiskdb usage [--top <n>] [--json] [--path <folder>]
```

Prints the size on disk (data files, write-ahead log, accounts and settings, other), the uncompressed size of keys, values and indexes, the size by type and by namespace, the `n` largest keys (10 by default), and how many records expire within an hour, a day, a week, later or never. Example output is in [How much space is used](/monitoring/#space). The dashboard's [Storage page](/dashboard/#storage) shows the same.

## Backups: `backups` {#backups}

```bash
ssdiskdb backups [list]                              # backups here and in the connected storage
ssdiskdb backups create [--encrypt] [--upload]
ssdiskdb backups upload <name>                       # copy to the connected storage
ssdiskdb backups fetch <name>                        # copy from the connected storage
ssdiskdb backups restore <name> --yes [--merge]      # saves the current data first
ssdiskdb backups delete <name> --yes [--remote]
ssdiskdb backups schedule --every <minutes> [--keep <n>] [--upload]
ssdiskdb backups schedule --off
ssdiskdb backups connect [--endpoint <url>] --region <region> --bucket <name> [--folder <path>] [--addressing virtual|path]
ssdiskdb backups disconnect                          # forgets the keys; stored backups stay
```

These work on the server's backups folder (`<database folder>/backups`) and the same settings as the dashboard's Backups page. Passphrases come from `SSDISKDB_BACKUP_PASSPHRASE` or `--passphrase-file <file>`; storage keys from `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN` for temporary keys). Leave out `--endpoint` for AWS S3. `restore` first saves the current data as `before-restore-<time>.ssdbak`, encrypted with the same passphrase when the restored backup is encrypted. The schedule's retention only deletes `auto-*` backups. Step by step: [Back up to S3, R2 or B2](/guides/backup-to-s3/).

## Data {#data}

```bash
ssdiskdb db methods [--json]
ssdiskdb db call set '["cart:42",{"items":2}]' --path ./data
ssdiskdb db call zrevrange '["leaderboard",0,9,{"withScores":true}]'
ssdiskdb db call del '["cart:42"]' --yes
ssdiskdb scan user: --type hash --limit 50      # keys containing "user:"
ssdiskdb ttl cart:42                            # remaining ms, -1 (no expiry) or -2 (missing)
ssdiskdb expire cart:42 60000                   # true, or false if the key is missing
ssdiskdb persist cart:42                        # true if an expiry was removed
```

- `db methods` lists every operation with its category and whether it reads or writes; operations that can remove data say "requires --yes".
- `db call <method> <JSON array>` runs one operation. The arguments are one JSON array in the method's order; in `cmd.exe`, adjust the quoting. Every operation is described in the [API reference](/api/).
- `scan [text] [--type <t>] [--limit <n>] [--cursor <c>]` lists keys that contain the text, page by page; the last line gives the `--cursor` for the next page. Each line is the storage key, a tab and the value. Storage keys start with their type (`s:` string, `h:` hash, `z:` sorted set, `l:` list, `st:` set, `json:`, ...), and in hash and sorted-set names `:` is written `%3A`: the hash `user:1` with field `name` shows as `h:user%3A1:name`. The text is matched against the key name as you wrote it.
- `ttl`, `expire` and `persist` work in milliseconds ([TTL](/features/ttl-expiration/#cli)).

`db call`, `ttl`, `expire` and `persist` also work against a remote server: add `--remote http://host:8971` (HTTP) or `--grpc host:8972`, with `--apiKey <key>` and `--serverId <id>`, or pass an `ssdiskdb://` connection URI.

## Accounts and allowed servers {#accounts}

```bash
ssdiskdb credentials --username admin --password 'a-long-secret'   # create or update the admin
ssdiskdb server add app-server                  # prints its generated API key
ssdiskdb server add 10.0.0.5 my-custom-key      # your own key, 8 characters or more
ssdiskdb server remove app-server
ssdiskdb server list                            # every allowed server, keys shortened
ssdiskdb server list --show-keys                # with the API keys in full (0.5 folders only)
ssdiskdb server scopes app-server --permissions read --keys 'cache:*'   # limit what the key may do
ssdiskdb server scopes app-server --rate 100/1s  # at most 100 requests a second
ssdiskdb server scopes app-server --full        # remove every limit
ssdiskdb subaccount create --username dev --password 'dev-password' --role junior
ssdiskdb subaccount remove dev
ssdiskdb subaccount list
```

- Passwords need at least 8 characters; usernames cannot contain `:`.
- `subaccount create` and `remove` ask for the admin password, and need an admin account to exist. Roles are `junior` (read-only) and `senior` (can change data); see [roles](/dashboard/#roles).
- A server folder created by 1.0 stores only hashes of the API keys, so `server list` shows `••••` and the last four characters, and a key is printed once, by `server add` or `server reissue` ([how keys are stored](/security/authentication/#key-storage)). For a folder from 0.5, `server list` shortens API keys (`ssdb_…81e2`) and `--show-keys` prints them in full, so keep that output private.
- `server scopes` limits one key: `--permissions` takes `read`, `write`, `publish` and `subscribe` (comma-separated), `--keys` takes key patterns such as `cache:*`, `--rate` a request limit such as `100/1s` (with `--burst`). Each call sets the whole rule. See [scopes](/security/authentication/#scopes) and [request limits](/security/authentication/#request-limits). Passwords on the command line can end up in your shell history; prefer the dashboard's setup link or Accounts page on shared machines.

These commands use the folder's settings file directly, so they work whether or not the server is running.

## Maintenance {#maintenance}

| Command | What it does |
| --- | --- |
| `info [--count-keys]` | Disk, cache, latency percentiles, LevelDB statistics, backup status |
| `usage [--top <n>]` | [Storage use](#usage) by type, namespace and key, and expiry |
| `health` | Storage, disk space, TTL worker; exit code 1 unless healthy |
| `check [--repair]` | Verify every record and index; `--repair` rebuilds index rows |
| `compact` | Compact LevelDB, which gives space from deleted data back to the disk |
| `readonly on\|off` | Toggle read-only mode on the running server |
| `repair` | LevelDB RepairDB on a stopped database |

`health` and `check` exit with code 1 when something is wrong, so scripts can use them. `repair` refuses to run while a server holds the folder; run `check --repair` after it.

## Backup and export files {#backup-files}

| Command | What it does |
| --- | --- |
| `backup <file> [--encrypt] [--no-compress]` | Point-in-time backup to any path |
| `verify <file>` | Check a backup's checksum (and its content when the passphrase is set) |
| `restore <file> --yes [--merge]` | Verify, then restore. No safety copy is taken; use `backups restore` for that. |
| `export <file.jsonl>` | Readable JSON Lines |
| `import <file.jsonl> --yes [--replace]` | Merge (or replace with `--replace`) from JSON Lines |

Backup passphrases come only from `SSDISKDB_BACKUP_PASSPHRASE` or `--passphrase-file`. See [Backup and restore](/features/backup-restore/).

## Redis migration {#migrate}

```bash
ssdiskdb migrate commands --source redis://localhost:6379
ssdiskdb migrate redis --source redis://localhost:6379 --target redis://localhost:6380 --dry-run
ssdiskdb migrate redis --source redis://localhost:6379 --path ./data --verify --report migration.json
ssdiskdb migrate verify --source redis://localhost:6379 --path ./data
```

Options: `--on-conflict skip|overwrite|fail`, `--match <glob>`, `--batch <n>`, `--retries <n>`, `--ttl-tolerance <ms>`, `--json`. Source and target can also come from `SSDISKDB_MIGRATE_SOURCE` and `SSDISKDB_MIGRATE_TARGET`. See [Migrate from Redis](/guides/migrate-from-redis/).

## Frequently asked questions {#faq}

### Can I use the CLI while the server is running? {#faq-running}

Yes. Data and maintenance commands are forwarded to the running server, and account commands use the settings file directly.

### How do I see the help of one command? {#faq-help}

`ssdiskdb service --help` and `ssdiskdb backups --help` have their own help. For the other commands, `ssdiskdb --help` lists all options.

## Related documentation {#related}

- [Dashboard](/dashboard/)
- [Run SSDiskDB in the background](/guides/run-in-background/)
- [Back up to S3, R2 or B2](/guides/backup-to-s3/)
- [Storage, durability and integrity](/architecture/storage-durability/)
- [Monitoring](/monitoring/)
- [API reference](/api/)
