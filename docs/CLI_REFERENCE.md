# CLI Reference

The `ssdiskdb` executable is a management and data-operation CLI for a local
LevelDB directory, with optional remote data calls. It does not manage multiple
named databases, backups, clusters, or operating-system services.

## Commands

```text
ssdiskdb --help
ssdiskdb --version
ssdiskdb start [options]
ssdiskdb credentials --username NAME --password PASSWORD [--path PATH]
ssdiskdb server add ADDRESS [API_KEY] [--path PATH]
ssdiskdb server remove ADDRESS [--path PATH]
ssdiskdb server list [--path PATH]
ssdiskdb subaccount create --username NAME --password PASSWORD [--role junior|senior] [--path PATH]
ssdiskdb subaccount remove USERNAME [--path PATH]
ssdiskdb subaccount list [--path PATH]
ssdiskdb db methods [--json]
ssdiskdb db call METHOD JSON_ARRAY [connection options] [--yes]
ssdiskdb ttl KEY [--path PATH]
ssdiskdb expire KEY MILLISECONDS [--path PATH]
ssdiskdb persist KEY [--path PATH]
```

`--path` selects the local LevelDB directory. It defaults to
`SSDISKDB_DATA_DIR`, then `./ssdb-local-db`.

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
| `--port` | Dashboard port; default `8971`. |
| `--path` | Local database directory. |
| `--remote`, `--remoteUrl` | Remote HTTP dashboard connection. |
| `--grpc` | Remote gRPC target. |
| `--apiKey`, `--api-key` | Remote API key. |
| `--serverId`, `--server-id` | Registered remote client identity. |
| `--grpc-port` | Local gRPC listener port; default `8972`. |
| `--resp-port` | Optional RESP2 listener port; disabled unless configured. |
| `--resp-host` | RESP bind address; defaults to `127.0.0.1`. |
| `--resp-password` | Optional RESP password; can also use `SSDISKDB_RESP_PASSWORD`. |
| `--resp-key`, `--resp-cert` | RESP TLS private key and certificate PEM paths. Both are required together. |
| `--resp-ca` | RESP client CA PEM path; enables client-certificate verification. |

The local dashboard and gRPC listener bind to all interfaces in the CLI start
path. gRPC is plaintext unless TLS is configured through the programmatic API.
Do not expose either listener publicly without a protected network and
appropriate TLS/authentication.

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
server ID and use the registered API key. The gRPC transport intentionally
supports fewer methods; unsupported calls return an error instead of a
success-shaped fallback.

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
- `server list` prints registered entries and API keys; protect terminal logs
  and command output accordingly.
- `subaccount create` and `subaccount remove` prompt for the admin password.
- Sub-account roles are `junior` (read-only dashboard data operations) and
  `senior` (data writes); only an admin can manage accounts.
- `credentials` creates the dashboard admin account, or updates it. Passwords
  need at least 8 characters; usernames cannot contain `:` or match a
  sub-account. Changing the account ends the old account's dashboard sessions.
- `subaccount` commands require an admin account to exist first.

Avoid passing production passwords on a shared command line or shell history.

## TTL commands

`ttl KEY` reports remaining TTL in milliseconds. `expire KEY MILLISECONDS`
sets a TTL, and `persist KEY` removes it. These commands currently target a
local database selected with `--path`.

## Shutdown and unavailable commands

Started clients close on Ctrl+C and SIGTERM. There is no `status`, `health`,
`restart`, `database create/list/delete`, backup/restore, compaction, cluster,
or replication command. Use the documented `/health` HTTP endpoint or your
service manager for process health and lifecycle.
