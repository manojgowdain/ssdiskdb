# CLI Reference

The `ssdiskdb` executable starts and manages a database folder, runs it as a
background service (systemd, launchd or a Windows sign-in entry), calls data
operations locally or remotely, reports storage use, runs maintenance and
managed backups (with copies in S3-compatible storage), and migrates data from
Redis. Commands that take `--path` are forwarded to a running `ssdiskdb start`
on that folder through its loopback control channel. It does not manage
clusters. The public page is docs/content/developer-tools/cli.md (/cli/).

## Commands

```text
ssdiskdb --help
ssdiskdb --version
ssdiskdb start [options]
ssdiskdb service install [options] [--name NAME]
ssdiskdb service status [--json] | url | start | stop | restart | uninstall [--name NAME]
ssdiskdb service logs [--lines N] [--follow] [--name NAME]
ssdiskdb usage [--top N] [--json] [--path PATH]
ssdiskdb backups [list] [--json] [--path PATH]
ssdiskdb backups create [--encrypt] [--upload] [--passphrase-file F]
ssdiskdb backups upload NAME | fetch NAME
ssdiskdb backups restore NAME --yes [--merge] [--passphrase-file F]
ssdiskdb backups delete NAME --yes [--remote]
ssdiskdb backups schedule --every MINUTES [--keep N] [--upload] | --off
ssdiskdb backups connect --endpoint URL --region REGION --bucket NAME [--folder PATH]
ssdiskdb backups disconnect
ssdiskdb credentials --username NAME --password PASSWORD [--path PATH]
ssdiskdb server add ADDRESS [API_KEY] [--path PATH]
ssdiskdb server remove ADDRESS [--path PATH]
ssdiskdb server list [--show-keys] [--path PATH]
ssdiskdb subaccount create --username NAME --password PASSWORD [--role junior|senior] [--path PATH]
ssdiskdb subaccount remove USERNAME [--path PATH]
ssdiskdb subaccount list [--path PATH]
ssdiskdb db methods [--json]
ssdiskdb db call METHOD JSON_ARRAY [connection options] [--yes]
ssdiskdb ttl KEY [--path PATH | connection options]
ssdiskdb expire KEY MILLISECONDS [--path PATH | connection options]
ssdiskdb persist KEY [--path PATH | connection options]
ssdiskdb info [--count-keys] [--json] [--path PATH]
ssdiskdb health [--path PATH]
ssdiskdb check [--repair] [--path PATH]
ssdiskdb compact [--path PATH]
ssdiskdb readonly on|off [--path PATH]
ssdiskdb repair [--path PATH]
ssdiskdb backup FILE [--encrypt] [--no-compress] [--passphrase-file F] [--path PATH]
ssdiskdb verify FILE [--passphrase-file F]
ssdiskdb restore FILE --yes [--merge] [--path PATH]
ssdiskdb export FILE.jsonl [--path PATH]
ssdiskdb import FILE.jsonl --yes [--replace] [--path PATH]
ssdiskdb scan [SUBSTRING] [--type T] [--limit N] [--cursor C]
ssdiskdb migrate commands --source REDIS_URL
ssdiskdb migrate redis --source REDIS_URL [--target REDIS_URL | --path PATH] [--dry-run]
    [--on-conflict skip|overwrite|fail] [--match GLOB] [--batch N] [--retries N] [--verify] [--report FILE]
ssdiskdb migrate verify --source REDIS_URL [--target REDIS_URL | --path PATH] [--ttl-tolerance MS]
```

`--path` selects the local LevelDB directory. It defaults to
`SSDISKDB_DATA_DIR`, then `./ssdb-local-db` if that folder exists, then (for
commands other than `start`) the data folder of the installed background
service named `ssdiskdb`, then `./ssdb-local-db`.

`ssdiskdb service --help` and `ssdiskdb backups --help` print their own help.
Other commands have no per-command help: `ssdiskdb usage --help` (and the other
maintenance commands) ignore `--help` and run against the default folder.

## Start and connection options

`start` without a remote option opens the local database, starts the dashboard
and gRPC listener, and optionally starts RESP2:

```powershell
ssdiskdb start --path .\data --port 8971 --grpc-port 8972
ssdiskdb start --resp-port 6380
```

Remote console connections can use `--remote URL` or `--grpc TARGET` with both
`--apiKey KEY` and `--serverId ID`. A supported `ssdiskdb://` connection URI can
also be passed with `--uri URI` or as a positional argument.

Start options include:

| Option | Behavior |
|---|---|
| `--port` | Dashboard port; default `8971` (or `SSDISKDB_PORT`). |
| `--path` | Local database directory. |
| `--host` | Dashboard and gRPC bind address; default `0.0.0.0` (or `SSDISKDB_HOST`). |
| `--cache` | In-memory cache entries (or `SSDISKDB_CACHE_ENTRIES`); off by default. |
| `--tls-key`, `--tls-cert` | HTTPS for the dashboard and TLS for gRPC (or `SSDISKDB_TLS_KEY`, `SSDISKDB_TLS_CERT`). |
| `--remote`, `--remoteUrl` | Remote HTTP dashboard connection. |
| `--grpc` | Remote gRPC target. |
| `--apiKey`, `--api-key` | Remote API key. |
| `--serverId`, `--server-id` | Registered remote client identity. |
| `--grpc-port` | Local gRPC listener port; default `8972`. |
| `--resp-port` | Optional RESP2 listener port; disabled unless configured (or `SSDISKDB_RESP_PORT`). |
| `--resp-host` | RESP bind address; defaults to `127.0.0.1` (or `SSDISKDB_RESP_HOST`). |
| `--resp-password` | Optional RESP password; can also use `SSDISKDB_RESP_PASSWORD`. |
| `--resp-key`, `--resp-cert` | RESP TLS private key and certificate PEM paths. Both are required together. |
| `--resp-ca` | RESP client CA PEM path; enables client-certificate verification. |

The local dashboard and gRPC listener bind to all interfaces in the CLI start
path unless `--host` is given (`service install` defaults to `127.0.0.1`).
gRPC is plaintext unless `--tls-key` and `--tls-cert` are given. Do not expose
either listener publicly without a protected network and appropriate
TLS/authentication.

The CLI also reads `SSDISKDB_PORT`, `SSDISKDB_DATA_DIR`,
`SSDISKDB_USERNAME`, and `SSDISKDB_PASSWORD`. When both credential variables are
set and no admin account exists, `start` creates the admin account from them; an
existing account is never overwritten. Without an account, `start` prints a
one-time dashboard setup link instead.

While `start` runs for a folder, other CLI commands still work on it:
`credentials`, `server` and `subaccount` use the folder's SQLite configuration
file, and `db call`, `ttl`, `expire` and `persist` are forwarded to the running
server over a loopback channel. A second `start` on the same folder exits with
"already running".

## Background service

`ssdiskdb service` (legacy/node-0.x/cli/service.ts) runs `ssdiskdb start` in the background:
a systemd unit on Linux (user unit, or system unit as root), a launchd agent or
daemon on macOS, a hidden launcher in the HKCU Run key on Windows with a
supervisor that restarts the server, and a detached supervised process where
there is no systemd (not restarted after a reboot).

- `install` defaults: `--host 127.0.0.1`, `--port 8971`, `--grpc-port 8972`,
  `--path $SSDISKDB_HOME/data` (`data-NAME` for other names), and a RESP port
  (6379, or 6380 when 6379 is taken) with a generated password stored in
  `$SSDISKDB_HOME/services/NAME.env`. `--no-redis` skips the RESP port;
  `--env-file FILE` supplies secrets instead (then no password is generated and
  RESP is opened only with an explicit `--resp-port`). `--resp-password` is
  refused. Accepted start options: `--port --host --grpc-port --cache
  --cache-policy --cache-max-bytes --durability --resp-port --resp-host
  --backup-interval --backup-keep --path --tls-key --tls-cert --resp-key
  --resp-cert --resp-ca --backup-dir --read-only`.
- `install` without options keeps the previous options; with options they
  replace the previous ones (the data folder and generated password are kept).
- `status` exits 0 when running, 3 when not. `url` prints
  `redis://default:PASSWORD@localhost:PORT`. `logs` shows 50 lines by default.
  `uninstall` removes the OS entry, definition and generated password; data and
  logs are kept.
- `SSDISKDB_HOME` (default `~/.ssdiskdb`) holds `services/`, `logs/` (10 MB
  rotation to `.log.1`) and the default data folder.

Public guide: docs/content/guides/run-in-background.md.

## Storage use

`ssdiskdb usage [--top N] [--json]` runs the `usage` admin operation (forwarded
to a running server): size on disk by kind, uncompressed size of keys, values
and indexes, size by type and namespace, the N largest keys (default 10) and
records by time left. The dashboard Storage page shows the same report.

## Managed backups

`ssdiskdb backups` (legacy/node-0.x/cli/backups.ts, legacy/node-0.x/core/backup-manager.ts) works on the
server's backups folder (`<database>/backups`, or the `--backup-dir` folder)
and the same settings as the dashboard Backups page:

- Names: `ssdiskdb-<time>.ssdbak` (by hand), `auto-<time>.ssdbak` (schedule),
  `before-restore-<time>.ssdbak` (safety copy taken by every `backups restore`,
  encrypted with the same passphrase when the restored backup is encrypted).
- `schedule --every MINUTES` takes 5 to 525600 minutes and `--keep` 1 to 1000;
  `--upload` is off unless given. Retention deletes only `auto-*` files, on the
  server and in the bucket separately. The schedule cannot be changed on a server
  started with `--backup-dir`/`--backup-interval`.
- `connect` reads `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` from the
  environment and tests the keys by writing, listing and deleting
  `ssdiskdb-connection-test-<time>.txt` before saving them in the settings file.
  The secret is never returned. `disconnect` forgets the keys and turns off
  scheduled uploads.
- One backup task runs at a time ("Please wait: ..."). Uploads are single PUTs,
  at most 5 GB.

Public guide: docs/content/guides/backup-to-s3.md.

## Data operations

`db methods` lists the API methods available to `db call`. Use `--json` for a
machine-readable catalog. Arguments are a JSON array in method-parameter order:

```powershell
ssdiskdb db call set '["cart:42",{"items":2}]' --path .\data
ssdiskdb db call hset '["profile","role","admin"]' --path .\data
ssdiskdb db call lrange '["events",0,-1]' --path .\data
ssdiskdb db call get '["cart:42"]' --remote http://127.0.0.1:8971 --apiKey KEY --serverId app-a
ssdiskdb db call get '["cart:42"]' --grpc 127.0.0.1:8972 --apiKey KEY --serverId app-a
```

The local client supports the complete SSDiskDB data API described in
[`API_REFERENCE.md`](API_REFERENCE.md). Remote HTTP calls are namespaced by
server ID and use the registered API key. The gRPC transport runs the same
operation catalog through the service layer (`Call` with a method name).

Methods marked destructive in `db methods` require `--yes`, including delete,
pop, rename, batch, and flush operations:

```powershell
ssdiskdb db call del '["cart:42"]' --yes --path .\data
```

The JSON argument must be a single shell argument. PowerShell and POSIX shells
accept single-quoted JSON as shown; adjust quoting for `cmd.exe`.

## Server and account management

- `server add ADDRESS [API_KEY]` registers an IP, hostname, or server ID. If no
  key is supplied, the CLI generates one and prints it once.
- `server remove ADDRESS` removes the registration.
- `server list` prints registered entries with their API keys shortened;
  `--show-keys` prints the keys in full, so protect that output.
- `subaccount create` and `subaccount remove` prompt for the admin password.
- Sub-account roles are `junior` (read-only dashboard data operations) and
  `senior` (data writes); only an admin can manage accounts.
- `credentials` creates the dashboard admin account, or updates it. Passwords
  need at least 8 characters; usernames cannot contain `:` or match a
  sub-account. Changing the account ends the old account's dashboard sessions.
- `subaccount` commands require an admin account to exist first.

Avoid passing production passwords on a shared command line or shell history.

## TTL commands

`ttl KEY` reports remaining TTL in milliseconds (`-1` no expiry, `-2`
missing). `expire KEY MILLISECONDS` sets a TTL and prints `true`, or `false`
when the key is missing. `persist KEY` removes it and prints `true`, or `false`
when there was no expiry. They target the local database at `--path`
(forwarded to its running server), or a remote server with `--remote URL` /
`--grpc TARGET` plus `--apiKey` and `--serverId`, or an `ssdiskdb://` URI.

## Shutdown and unavailable commands

Started clients close on Ctrl+C and SIGTERM. Process lifecycle for a background
server is `ssdiskdb service status|start|stop|restart`; health is `ssdiskdb
health` or `GET /health`. There is no `database create/list/delete`, cluster,
or replication command.

## Start options added in 0.5

| Option | Environment | Meaning |
| --- | --- | --- |
| `--durability async|sync` | `SSDISKDB_DURABILITY` | `sync` fsyncs every write. |
| `--read-only` | | Reject all client writes. |
| `--cache-policy lru|lfu` | `SSDISKDB_CACHE_POLICY` | With `--cache`. |
| `--cache-max-bytes N` | `SSDISKDB_CACHE_MAX_BYTES` | Byte bound for the cache. |
| `--backup-dir DIR` + `--backup-interval MINUTES` | `SSDISKDB_BACKUP_DIR`, `SSDISKDB_BACKUP_INTERVAL_MINUTES` | Scheduled backups. |
| `--backup-keep N` | `SSDISKDB_BACKUP_KEEP` | Retention count. |
| | `SSDISKDB_BACKUP_PASSPHRASE` | Encrypts scheduled and CLI backups. |
| | `SSDISKDB_METRICS_TOKEN` | Bearer token for `GET /metrics`. |

## Maintenance commands

- `health` and `check` exit with status 1 when the database is not healthy / consistent, so they can be used in scripts.
- `restore` and `import` require `--yes`. `restore` verifies the whole file first and blocks client writes while it runs.
- `repair` refuses to run while a server holds the folder.
- Passphrases are read from `SSDISKDB_BACKUP_PASSPHRASE` or `--passphrase-file` only.

## Redis migration

`migrate` reads the source with SCAN and writes either to a Redis-protocol
target (`--target redis://…`, normally SSDiskDB's RESP listener) or to the
database folder (`--path`). URLs may come from `SSDISKDB_MIGRATE_SOURCE` /
`SSDISKDB_MIGRATE_TARGET`. Exit status is 1 when keys failed, the migration
was aborted by `--on-conflict fail`, or verification found differences. See
[REDIS_MIGRATION.md](REDIS_MIGRATION.md).
