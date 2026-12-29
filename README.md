# SSDiskDB

**Persistent Storage. Intelligent Caching.**

SSDiskDB is a disk-first key-value database. Your data lives on SSD/NVMe in
Google LevelDB and survives restarts; an optional in-memory cache keeps the
hottest keys in RAM. Applications reach it over **gRPC**, a **REST/HTTP API**
and the **Redis protocol**, so a Redis library you already use connects
unchanged, and native clients exist for **Node.js, Python, Go, Rust and Java**.
A web **dashboard** and a **CLI** manage it.

> [!IMPORTANT]
> **SSDiskDB 1.0.0 is in its final stage.** The Rust engine, the Go
> dashboard and CLI, and all five 1.0 clients are built and tested
> (185 of 237 planned steps; 161 of the 164 steps needed for 1.0.0). What is
> left is the release itself (Phase 14). Live progress:
> [`project-phases/STATUS.md`](project-phases/STATUS.md).
>
> Until 1.0.0 is released, the install scripts give the **0.5** server; see
> [Using 0.5 today](#using-05-today). Already published for 1.0: the Docker image
> `manoj20002/ssdiskdb` (1.0.1, amd64) and the Node.js, Python and Go clients.
> 1.0 opens 0.5 data folders, backups and API keys without conversion.

- **Documentation:** <https://ssdiskdb.manojgowda.in/docs/> · **JavaScript:** <https://ssdiskdb.js.org> · **For AI agents:** <https://ssdiskdb.manojgowda.in/ai/>
- **Author:** [Manoj Gowda](https://manojgowda.in/) · **License:** Apache-2.0

---

## Contents

- [Why disk-first](#why-disk-first)
- [Features](#features)
- [How fast it is](#how-fast-it-is)
- [Architecture](#architecture)
- [Run SSDiskDB 1.0 from source](#run-ssdiskdb-10-from-source)
- [Connect from your application](#connect-from-your-application)
- [Redis compatibility and migration](#redis-compatibility-and-migration)
- [Dashboard and CLI](#dashboard-and-cli)
- [Testing](#testing)
- [Project status](#project-status)
- [Repository layout](#repository-layout)
- [Using 0.5 today](#using-05-today)
- [Links](#links)

## Why disk-first

```
Usual cache:  Application → Redis / RAM → Database
SSDiskDB:     Application → SSDiskDB → in-memory cache (optional) → LevelDB → SSD / NVMe
```

RAM is fast but expensive as data grows. SSDiskDB keeps the large body of
data on persistent storage and only the hottest keys in RAM, so the data set
can be much larger than memory and survives restarts. Use it as a cache in
front of your primary database, as a session or queue store, or as the
database itself for key-value data.

## Features

- **Data types:** strings and counters, hashes, lists, sets, sorted sets (with
  a score index for range queries), JSON documents, streams, geospatial sets,
  bitmaps and HyperLogLog counts.
- **TTL** in milliseconds on keys of any type, stored on disk so it survives
  restarts.
- **Transactions:** all-or-nothing atomic batches with conditions,
  compare-and-set, atomic counters; `WATCH`/`MULTI`/`EXEC` over the Redis
  protocol.
- **Messaging:** Pub/Sub with NATS-style subjects (`orders.*`, `orders.>`),
  binary messages and request/reply, over the Redis protocol, gRPC and HTTP
  (Server-Sent Events for browsers); blocking commands (`BLPOP`, `BLMOVE`,
  `BZPOPMIN`, `XREAD BLOCK`) that wake the moment data arrives; stream
  consumer groups (`XGROUP`, `XREADGROUP`, `XACK`, `XPENDING`, `XAUTOCLAIM`)
  and age-based stream retention (`MAXAGE`).
- **Intelligent caching:** optional in-memory cache with LRU or LFU eviction,
  entry and byte limits, negative caching, second-hit admission, warm-up and
  stampede protection. LevelDB stays the source of truth.
- **Backups:** consistent point-in-time backups (gzip, AES-256-GCM), verified
  restore with an automatic safety copy, schedules with retention, copies in
  AWS S3, Cloudflare R2 or any S3-compatible storage, JSON Lines export and
  import.
- **Operations:** configurable write durability (fsync), read-only mode,
  health and integrity checks, LevelDB repair and compaction, latency
  percentiles and a Prometheus `/metrics` endpoint.
- **Multi-tenant by design:** every application signs in with its own server
  ID and API key and sees only its own keys.
- **Security:** no default credentials, dashboard accounts with admin, senior
  and junior (read-only) roles, login throttling, TLS on every transport.
- **Background service** for Linux (systemd), macOS (launchd) and Windows.

## How fast it is

The 1.0 engine, measured on a four-core laptop (Intel i5-8265U, Windows 10) with
the load generator on the same machine:

| | Requests a second |
|---|---:|
| Reads, Redis protocol, 64 connections | about 47,000 |
| Writes, Redis protocol, 64 connections | about 35,000 |
| Reads, gRPC, 64 connections | about 17,000 |
| Reads with 617 MiB of data in 160 MiB of memory, 64 connections | about 20,000 |

With the same requests it usually answers 1.4 to 5 times as many as 0.5, on Windows
and Linux. One case was slower: `MGET` of 100 keys over the Redis protocol with few
connections on Windows (0.83 times). Method and all results:
[benchmarks](https://ssdiskdb.manojgowda.in/docs/architecture/benchmarks/),
[`benchmarks/`](benchmarks/).

## Architecture

```
  Your applications                                 People
  ─────────────────                                 ──────
  Node.js · Python · Go · Rust · Java SDKs          Browser ──► Dashboard  :8970  (Go + React, SQLite)
  any Redis library · curl / any HTTP client        Terminal ─► CLI `ssdiskdb`  (Go)
        │ gRPC :8972   │ HTTP/REST :8971   │ Redis :6379          │ admin gRPC :8973
        ▼              ▼                   ▼                      ▼
  ┌──────────────────────────────────────────────────────────────────────┐
  │  ssdiskdb-server  (Rust)                                             │
  │  auth & namespaces · commands · Pub/Sub · blocking waiters · cache   │
  │  backups · metrics · integrity                                       │
  ├──────────────────────────────────────────────────────────────────────┤
  │  Google LevelDB 1.23 (official C API)  →  SSD / NVMe                 │
  └──────────────────────────────────────────────────────────────────────┘
```

| Component | Language | Default port | Folder |
|---|---|---|---|
| Engine `ssdiskdb-server`: HTTP/REST API | Rust | 8971 | [`engine/`](engine/) |
| Engine: gRPC data API ([`data.proto`](proto/ssdiskdb/v1/data.proto)) | Rust | 8972 | [`engine/`](engine/) |
| Engine: admin API for the dashboard and CLI ([`admin.proto`](proto/ssdiskdb/v1/admin.proto)) | Rust | 8973 | [`engine/`](engine/) |
| Engine: Redis protocol (RESP2 and RESP3) | Rust | off unless `--resp-port` is given | [`engine/`](engine/) |
| Dashboard `ssdiskdb-dashboard` | Go, React | 8970 | [`dashboard/`](dashboard/) |
| CLI `ssdiskdb` | Go | — | [`cli/`](cli/) |

The REST and gRPC contracts and their error messages are frozen
([`proto/`](proto/), [`api-spec/`](api-spec/),
[`conformance/errors.md`](conformance/errors.md)), and every client must pass
the same cross-language conformance suites.

## Run SSDiskDB 1.0 from source

Needs Rust (stable), Go 1.26+ and Node.js 20+.

```bash
git clone --recurse-submodules https://github.com/manojgowdain/ssdiskdb.git && cd ssdiskdb

# The engine
(cd engine && cargo build --release -p ssdb-server)

# The dashboard (the React UI is embedded into the Go binary) and the CLI
(cd dashboard/web && npm ci && npm run build)
(cd dashboard && go build -o ../bin/ssdiskdb-dashboard ./cmd/ssdiskdb-dashboard)
(cd cli && go build -o ../bin/ssdiskdb ./cmd/ssdiskdb)
cp engine/target/release/ssdiskdb-server bin/
export PATH="$PWD/bin:$PATH"
```

Run the engine and the dashboard in the foreground, or install them as a
background service that starts after every reboot:

```bash
ssdiskdb start                 # engine + dashboard, Ctrl-C to stop
ssdiskdb service install       # or as a service; also: status, stop, start, logs, uninstall
ssdiskdb service url           # the addresses to connect to
```

Or run the engine on its own:

```bash
ssdiskdb-server --path ./data --resp-port 6379   # HTTP 8971, gRPC 8972, admin 8973, Redis 6379
```

Open the dashboard at <http://localhost:8970>. On first start it asks for the
setup token it prints, and you create the admin account. Then register each
application that connects; the API key is shown once:

```bash
ssdiskdb server add my-app
```

## Connect from your application

A connection URI names the key, the address and the application's server ID:
`ssdiskdb://<api-key>@<host>:<port>/<server-id>`. The 1.0 clients use gRPC
(port 8972) by default; each can use HTTP instead.

**Node.js, Bun, Deno** (`npm install @manojgowdain/ssdiskdb`):

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app");
await db.set("user:1", { name: "Asha" }, { ttl: 60_000 });   // expires in 60 s
console.log(await db.get("user:1"));
```

**Python** (`pip install ssdiskdb`):

```python
import ssdiskdb

with ssdiskdb.connect("ssdiskdb://<api-key>@localhost:8972/my-app") as db:
    db.zset("scores", "asha", 10)
```

**Go** (`go get github.com/manojgowdain/ssdiskdb-go`):

```go
db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8972/my-app")
```

**Rust** (crate `ssdiskdb`, [not on crates.io yet](rust-sdk/README.md#install)):

```rust
let db = ssdiskdb::Client::connect("ssdiskdb://<api-key>@localhost:8972/my-app").await?;
```

**Java** (`io.github.manojgowdain:ssdiskdb`, [not on Maven Central yet](java-sdk/README.md#install)):

```java
try (SSDiskDB db = SSDiskDB.connect("ssdiskdb://<api-key>@localhost:8972/my-app")) { ... }
```

**Any language, over HTTP:**

```bash
curl -u my-app:<api-key> http://localhost:8971/v1/set -d '["user:1", {"name": "Asha"}]'
curl -u my-app:<api-key> http://localhost:8971/v1/get/user:1
curl -u my-app:<api-key> -N "http://localhost:8971/v1/subscribe?subject=orders.*"   # live messages (SSE)
```

Each SDK's README has the full guide: [Node.js](node-sdk/README.md),
[Python](python-sdk/README.md), [Go](go-sdk/README.md),
[Rust](rust-sdk/README.md), [Java](java-sdk/README.md). The
[API reference](https://ssdiskdb.manojgowda.in/docs/api/) shows every operation over each
transport.

## Redis compatibility and migration

Point your Redis library at the Redis port and sign in with the server ID and
its API key:

```js
import { createClient } from "redis";

const client = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
await client.connect();
await client.set("user:1", "Asha");
```

RESP2 and RESP3 work; node-redis, ioredis, connect-redis and redis-py are
tested, along with Pub/Sub, blocking commands, transactions and stream
consumer groups. Lua scripts are not supported, so tools built on them (BullMQ,
redis-py's `Lock`) do not work yet; see
[Redis compatibility](https://ssdiskdb.manojgowda.in/docs/resp/). Data written through
Redis is read by the native clients and the other way round.

Move an existing Redis deployment with the CLI:

```bash
ssdiskdb migrate commands --source redis://localhost:6379      # which commands does my app use, are they supported?
ssdiskdb migrate redis --source redis://localhost:6379 --target redis://localhost:6380 --verify --report migration.json
```

Keys of types SSDiskDB cannot store are listed in the report, never dropped
silently. See the
[migration guide](https://ssdiskdb.manojgowda.in/docs/guides/migrate-from-redis/).

## Dashboard and CLI

The **dashboard** (<http://localhost:8970>) shows what the database is doing
and lets you change it: an overview of traffic and latency, a key browser with
search, editing and expiry, a console that runs any operation, live Pub/Sub,
storage use, backups and their buckets, allowed application servers and their
keys, dashboard accounts, and copy-ready connection snippets. Layout, theme
and colours are per user.

The **CLI** `ssdiskdb` does the same from a terminal: `start`, `service`,
`server` (add, list, block, reissue, remove), `subaccount`, `backups`, `db`
(health, integrity, compaction, read-only), `call` for any operation,
`migrate`, `config`, and `self update`. It also runs on your own computer and
works with a server elsewhere, through SSH or with an app's connection address:

```bash
ssdiskdb context add prod --ssh user@your-server --sudo
ssdiskdb setup        # an app with its key, the dashboard account, daily backups
ssdiskdb doctor       # what is wrong, and how to fix it
ssdiskdb dashboard    # opens it in your browser, through SSH
```

## Testing

Every part is tested on its own (cargo, `go test`, vitest, pytest, Maven, the
Node test runner), every client passes the same
[conformance suites](conformance/) over gRPC and HTTP, and
[`playwright/`](playwright/) runs **the whole project in one run with one
report**:

- **`api`**: the engine's HTTP API, Pub/Sub over HTTP and the dashboard's JSON
  API, against the real programs started on free ports;
- **`dashboard`**: the dashboard in Chromium (sign-in, every page, the main
  task on each page);
- **`suites`**: every suite above as one test each (engine fmt, clippy and
  tests, the five SDKs and the 0.x package, the dashboard and CLI, the 14
  conformance suites).

```bash
(cd engine && cargo build -p ssdb-server)
(cd dashboard/web && npm ci && npm run build)
cd playwright && npm ci && npx playwright install chromium
npm run test:api && npm run test:ui                     # seconds
SSDB_E2E_STACK=0 npx playwright test --project=suites   # everything else (long)
npm run report                                          # the HTML report
```

GitHub Actions runs all of it on every push to `main` (job **Playwright
(whole project)**, next to the per-component jobs) and keeps the report as a
build artifact. Tests change with the code in the same commit; see the
[test plan](docs/superpowers/plans/2026-12-22-playwright-e2e.md).

## Project status

SSDiskDB 1.0.0 is built in small steps, each ending with a check that must
pass; the Rust engine was tested against the 0.5 engine until both gave the
same results, byte for byte.

| Phase | State |
|---|---|
| 0–4 Decisions, contract, safety net, scaffolding, LevelDB binding | ✅ done |
| 5 Rust core · 6 Rust server | ✅ done |
| 7 Go dashboard · 8 Frontend · 9 Go CLI | ✅ done |
| 10 Node.js SDK 1.0 · 11 Python, Go, Rust and Java SDKs | ✅ done |
| 12 All-in-one modules: Pub/Sub ✅, blocking operations ✅, stream consumer groups ✅, event topics ✅, job queues ✅, locks ✅, keyspace events ✅, MULTI/EXEC ✅, SDK helpers and dashboard pages ✅ | ✅ done |
| 13 Security: hashed API keys, scopes, encrypted secrets, per-key limits, audit, tracing | ✅ done |
| 14 Release 1.0.0: packages, installers, benchmarks, docs | 🔄 16 of 19 |
| 15–17 Cluster (Raft), Backups 2.0, CLI 2.0 | ⏳ after 1.0 |

Details: [`project-phases/STATUS.md`](project-phases/STATUS.md) (current step),
[`project-phases/phases/`](project-phases/phases/) (checklists),
[`project-phases/LOG.md`](project-phases/LOG.md) (session log), and the
[design and decisions](docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

**Upgrading from 0.5:** data folders, backups and API keys work as they are,
and until 1.0.0 is released a folder can always go back to 0.5. The Node.js
package becomes a remote client only: the embedded mode
(`new SSDiskDB("./folder")`) stays in 0.x. In the 1.0 clients `ssdiskdb://`
means gRPC on port 8972 (use the `http` transport option for port 8971), and
the dashboard moves to its own port, 8970.

## Repository layout

| Folder | What it holds |
| --- | --- |
| [`engine/`](engine/) | The database server, `ssdiskdb-server` (Rust workspace on LevelDB): HTTP/REST, gRPC, Redis protocol |
| [`dashboard/`](dashboard/) | The dashboard, `ssdiskdb-dashboard` (Go backend, React UI in `dashboard/web/`) |
| [`cli/`](cli/) | The command line, `ssdiskdb` (Go) |
| [`node-sdk/`](node-sdk/), [`python-sdk/`](python-sdk/), [`go-sdk/`](go-sdk/), [`rust-sdk/`](rust-sdk/), [`java-sdk/`](java-sdk/) | The 1.0 clients. Python is on [PyPI](https://pypi.org/project/ssdiskdb/); Go is released from [ssdiskdb-go](https://github.com/manojgowdain/ssdiskdb-go) |
| [`proto/`](proto/), [`api-spec/`](api-spec/) | The gRPC and REST contracts |
| [`conformance/`](conformance/), [`test/`](test/) | The error contract and the cross-language suites every client must pass |
| [`playwright/`](playwright/) | One test run for the whole project, in a real browser and over HTTP |
| [`legacy/node-0.x/`](legacy/node-0.x/) | The 0.x npm/JSR package (library, CLI, dashboard); no new work |
| [`docs/`](docs/) | The JavaScript documentation, <https://ssdiskdb.js.org> (Docusaurus). The complete documentation is in [ssdiskdb/website](https://github.com/ssdiskdb/website) |
| [`project-phases/`](project-phases/) | Build status, step checklists and session log |

## Using 0.5 today

The published release is 0.5, a Node.js package that runs embedded in your
process or as a server:

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | bash      # Linux, macOS, Git Bash
irm https://ssdiskdb.js.org/install.ps1 | iex             # Windows PowerShell
npm install @manojgowdain/ssdiskdb@0.5                    # or as a library
```

The [0.x README](legacy/node-0.x/README.md) is its full guide. Everything you
store with 0.5 opens in 1.0.

## Links

- Documentation: <https://ssdiskdb.manojgowda.in/docs/>, and for JavaScript <https://ssdiskdb.js.org>
- Integration guide for AI agents: <https://ssdiskdb.manojgowda.in/ai/>
- Blog post: <https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching>
- npm: <https://www.npmjs.com/package/@manojgowdain/ssdiskdb> · JSR: <https://jsr.io/@manojgowdain/ssdiskdb> · PyPI: <https://pypi.org/project/ssdiskdb/>
- Source and issues: <https://github.com/manojgowdain/ssdiskdb>
- Author: [Manoj Gowda](https://manojgowda.in/)
