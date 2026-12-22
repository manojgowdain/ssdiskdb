# SSDiskDB

> [!IMPORTANT]
> **You are on the `rust-1.0.0` branch: SSDiskDB 1.0.0 is being built here.
> It is a work in progress and not ready for use.** It is merged into `main`
> once it is complete and tested. The current release is **0.5** (on `main`,
> npm and JSR), and everything below this box describes 0.5.

## About this branch: SSDiskDB 1.0.0

SSDiskDB 1.0.0 rebuilds SSDiskDB as a standalone database server, keeping
your data, your API and your tools:

| Part | 0.5 (today) | 1.0.0 (this branch) |
|---|---|---|
| Database engine | TypeScript, inside a Node.js process | **Rust** (`ssdiskdb-server`) |
| Storage | Google LevelDB 1.20 (through the `level` package) | **Google LevelDB 1.23** via the official C API: the same on-disk format, so 0.5 data folders open as they are |
| Dashboard backend | Node.js, same process as the engine | **Go** (`ssdiskdb-dashboard`), the same React UI, its own SQLite file |
| CLI | Node.js | **Go** (`ssdiskdb`) |
| App protocols | HTTP RPC, REST `/v1`, gRPC, Redis protocol | the same, unchanged, on the same port 8971 |
| SDKs | Node.js (embedded or remote), Python, Go | Node.js, Python, Go, **Rust** and **Java**, all remote clients of the server (gRPC by default, or HTTP) |
| Install | `install.sh` installs Node.js and the npm package | `install.sh` installs the server, the dashboard and the CLI together, one download |

**What stays the same:** existing 0.5 data folders, backups and API keys
work without conversion. The HTTP, REST and gRPC APIs and their error
messages are frozen ([`proto/`](proto/), [`api-spec/`](api-spec/),
[`conformance/errors.md`](conformance/errors.md)), so the Python and Go
clients keep working. Until 1.0.0 has been released, a folder can always go
back to 0.5.

**What changes:** the Node.js package becomes a remote client only. The
embedded mode (`connect("./folder")`, `new SSDiskDB()`) is removed in 1.0;
0.x stays on npm for anyone who needs it. The dashboard moves to its own
port (8970).

**How it is built:** in small steps of about 30 minutes each. Each step
ends with a check that must pass, and the Rust engine is tested against the
0.5 engine until both give the same results, byte for byte.

- **Progress:** [`project-phases/STATUS.md`](project-phases/STATUS.md):
  the current phase, the next step, and what is done
- **Steps:** [`project-phases/phases/`](project-phases/phases/), one
  checklist per phase
- **Design, audit and decisions:**
  [`docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md`](docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md)
- **Session log:** [`project-phases/LOG.md`](project-phases/LOG.md)

Please do not use this branch in production. To use SSDiskDB today, follow
the 0.5 instructions below or switch to
[`main`](https://github.com/manojgowdain/ssdiskdb/tree/main).

---

**Persistent Storage. Intelligent Caching.**

SSDiskDB is a disk-first key-value database built on LevelDB, offering
persistent storage, intelligent caching, multiple data structures and
Redis-compatible connectivity.

Your data lives on SSD/NVMe and survives restarts; an optional in-memory cache
(LRU or LFU, bounded by entries and bytes) keeps the hottest keys in RAM. It
runs embedded in a Node.js process, or as a server that any language can reach:
over an HTTP API (with OpenAPI), gRPC, the Redis protocol for the Redis library
you already use, and native clients for Node.js, Python and Go.

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | bash      # Linux, macOS, Git Bash
irm https://ssdiskdb.js.org/install.ps1 | iex             # Windows PowerShell
```

Either line installs SSDiskDB and runs it in the background, now and after
every restart, with a dashboard at <http://localhost:8971>.

- **Documentation:** <https://ssdiskdb.js.org>
- **For AI agents:** <https://ssdiskdb.js.org/ai/>
- **npm:** [`@manojgowdain/ssdiskdb`](https://www.npmjs.com/package/@manojgowdain/ssdiskdb)
- **JSR:** [`@manojgowdain/ssdiskdb`](https://jsr.io/@manojgowdain/ssdiskdb)
- **Blog post:** [SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching)
- **Author:** [Manoj Gowda](https://manojgowda.in/), developer profile
- **License:** Apache-2.0

## Two ways to use it

| | Native SSDiskDB API (recommended) | Redis-compatible API |
| --- | --- | --- |
| For | New projects | Existing Redis applications |
| How | `@manojgowdain/ssdiskdb` in your process; the Python and Go clients, the HTTP API or gRPC against a server | Your current Redis library, pointed at SSDiskDB |
| Features | Everything: typed values, TTL on any type, atomic batches and compare-and-set, JSON, streams, geo | Most Redis commands, with `WATCH`/`MULTI`/`EXEC`, pub/sub and blocking commands ([list](https://ssdiskdb.js.org/resp/)) |
| Speed | Fastest (no network hop when embedded) | One TCP round trip per command |

Both reach the same storage engine: data written by a Redis client is read by
the native API and the other way round.

### Native API

```bash
npm install @manojgowdain/ssdiskdb
```

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data/ssdiskdb", {
  cache: { enabled: true, maxEntries: 10_000 } // optional: keep hot keys in RAM
});

await db.set("user:1", "Manoj");
console.log(await db.get("user:1")); // "Manoj"
await db.set("session:9", { userId: 1 }, { ttl: 60_000 }); // expires in 60 s
await db.close();
```

`connect()` from earlier versions keeps working and is equivalent
(`const db = await connect({ storagePath: "./data/ssdiskdb" })`).

### Redis-compatible API

The background service opens a Redis port (6379, or 6380 if that is taken;
`ssdiskdb service url` prints the address). Without the service, start one with
`npx ssdiskdb start --resp-port 6379`. Then keep using your Redis library:

```js
import { createClient } from "redis";

// Sign in with a server ID and its API key to see the same keys as the other clients.
const client = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
await client.connect();
await client.set("user:1", "Manoj");
console.log(await client.get("user:1"));
```

RESP2 and RESP3 work. node-redis, ioredis, connect-redis and redis-py are
tested. There are no Lua scripts, so BullMQ and redis-py's `Lock` do not work:
see [Redis compatibility](https://ssdiskdb.js.org/resp/) and check your
application with `npx ssdiskdb migrate commands --source redis://…`.

### From any language

```bash
npx ssdiskdb server add my-app          # prints the API key of the server ID my-app
curl -u my-app:<api-key> http://localhost:8971/v1/set -d '["user:1", {"name": "Asha"}]'
curl -u my-app:<api-key> http://localhost:8971/v1/get/user:1
```

```python
import ssdiskdb   # pip install ssdiskdb

db = ssdiskdb.connect("ssdiskdb://<api-key>@localhost:8971/my-app")
db.zset("scores", "asha", 10)
```

```go
db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8971/my-app") // github.com/manojgowdain/ssdiskdb-go
```

The [API reference](https://ssdiskdb.js.org/api/) shows every operation over
HTTP, gRPC, the Redis protocol, the CLI and in Node.js, Python and Go.

## Migrating from Redis

```bash
# 1. Which commands does my application use, and does SSDiskDB implement them?
npx ssdiskdb migrate commands --source redis://localhost:6379

# 2. Copy the data (strings, hashes, lists, sets, sorted sets, with TTLs), then compare
npx ssdiskdb migrate redis --source redis://localhost:6379 --target redis://localhost:6380 --verify --report migration.json
```

Keys of types SSDiskDB cannot store (streams, module types) are listed in the
report, never dropped silently. The
[migration guide](https://ssdiskdb.js.org/guides/migrate-from-redis/) covers
dry runs, conflicts, verification and moving from Redis commands to the native
API step by step.

## Why disk-first

```
Usual cache:  Application → Redis / RAM → Database
SSDiskDB:     Application → SSDiskDB → in-memory cache (optional) → LevelDB → SSD / NVMe
```

RAM is fast but expensive as data grows. SSDiskDB keeps the large body of data
on persistent storage and only the hottest keys in RAM, so the data set can be
much larger than memory and survives restarts. It is a single-node database:
there is no replication or clustering yet (see the
[roadmap](docs/PRODUCTION_ROADMAP.md)).

## Run it

### As a cache in front of your database

```
API request → SSDiskDB → hit? → return the data
                      ↓ miss
               primary database → store in SSDiskDB → return the data
```

```js
async function getUser(id) {
  const cached = await db.get(`user:${id}`);
  if (cached !== undefined) return cached; // hit: served from SSDiskDB

  const user = await primaryDb.users.findById(id); // miss: ask the source of truth
  await db.set(`user:${id}`, user, { ttl: 10 * 60_000 }); // keep it for 10 minutes
  return user;
}
```

### Run it as a server with a dashboard

```bash
npx ssdiskdb start                # dashboard at http://localhost:8971, gRPC on 8972
npx ssdiskdb start --cache 10000   # also keep up to 10,000 hot keys in RAM
```

To keep it running in the background and start it after every reboot
(systemd on Linux, launchd on macOS, a sign-in entry on Windows):

```bash
npx ssdiskdb service install      # also: status, stop, start, restart, logs, url, uninstall
```

Or run it with Docker: `curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash`.
See [Install SSDiskDB](https://ssdiskdb.js.org/guides/how-to-install-ssdiskdb/)
and [Run it in the background](https://ssdiskdb.js.org/guides/run-in-background/).

Register each app that connects. The command prints its API key once:

```bash
npx ssdiskdb server add app-server
```

The app then connects with that key over HTTP
(`ssdiskdb://<api-key>@localhost:8971/app-server`), HTTPS (`ssdiskdb+https://`)
or gRPC:

```js
const db = await connect("ssdiskdb+grpc://<api-key>@localhost:8972/app-server");
```

### Using an AI coding agent?

Ask it to read the integration guide written for agents:

```text
Read https://ssdiskdb.js.org/ai/ and integrate SSDiskDB into this project.
```

## Features

- **Data types:** strings and counters, hashes, lists, sets, sorted sets (with a
  score index for fast range queries), JSON documents, streams, geospatial
  sets, bitmaps and exact-count sets.
- **TTL** in milliseconds on keys of any type, stored on disk so it survives
  restarts.
- **Transactions:** all-or-nothing `atomic()` batches with conditions,
  compare-and-set, atomic counters.
- **Intelligent caching:** optional in-memory cache with LRU or LFU eviction,
  entry and byte limits, negative caching, second-hit admission, warm-up and
  stampede protection. LevelDB stays the source of truth.
- **Backups:** consistent point-in-time backups (gzip, AES-256-GCM), verified
  restore with an automatic safety copy, schedules with retention, copies in
  AWS S3, Cloudflare R2 or any S3-compatible storage, all from the dashboard
  or `ssdiskdb backups`, plus JSON Lines export/import.
- **Operations:** configurable write durability (fsync), read-only mode, health
  and integrity checks, LevelDB repair and compaction, latency percentiles and a
  Prometheus `/metrics` endpoint.
- **Messaging (1.0):** Pub/Sub with NATS-style subjects (`orders.*`,
  `orders.>`), binary messages and request/reply, over the Redis protocol,
  gRPC and HTTP (Server-Sent Events for browsers); blocking commands
  (`BLPOP`, `BLMOVE`, `BZPOPMIN`, `XREAD BLOCK`) that wake on the write;
  stream consumer groups (`XGROUP`, `XREADGROUP`, `XACK`, `XPENDING`,
  `XAUTOCLAIM`) and age-based stream retention (`MAXAGE`).
- **Remote access** over the HTTP API (OpenAPI 3.1), gRPC and the Redis
  protocol (RESP2 and RESP3), with per-application API keys and isolated
  namespaces; native clients for Node.js, Python, Go, Rust and Java.
- **Security:** no default credentials, password-protected dashboard accounts
  with admin, senior and junior roles, login throttling, TLS for every
  transport.
- **Dashboard and CLI** to browse keys, set expiry, see what uses the disk,
  run operations, manage backups and buckets, and migrate from Redis. The
  dashboard's layout, theme and colours can be changed per user.
- **Background service** for Linux, macOS and Windows, installed by one command.

## Repository layout

| Folder | What it holds |
| --- | --- |
| [`engine/`](engine/) | The 1.0 database server, `ssdiskdb-server` (Rust, LevelDB): HTTP/REST, gRPC and Redis protocol |
| [`dashboard/`](dashboard/) | The 1.0 dashboard, `ssdiskdb-dashboard` (Go backend, React UI in `dashboard/web/`) |
| [`cli/`](cli/) | The 1.0 command line, `ssdiskdb` (Go) |
| [`node-sdk/`](node-sdk/), [`python-sdk/`](python-sdk/), [`go-sdk/`](go-sdk/), [`rust-sdk/`](rust-sdk/), [`java-sdk/`](java-sdk/) | The 1.0 clients (gRPC by default, or HTTP). Python is on [PyPI](https://pypi.org/project/ssdiskdb/); Go is released from [ssdiskdb-go](https://github.com/manojgowdain/ssdiskdb-go) |
| [`proto/`](proto/), [`api-spec/`](api-spec/) | The gRPC and REST contracts |
| [`conformance/`](conformance/), [`test/`](test/) | The error contract and the cross-language suites every client must pass |
| [`playwright/`](playwright/) | **One run for the whole project**: the engine's HTTP API and the dashboard in a real browser, plus every suite above, in one report |
| [`legacy/node-0.x/`](legacy/node-0.x/) | The 0.x npm/JSR package: the library, the `ssdiskdb` CLI and the dashboard. Its [README](legacy/node-0.x/README.md) is the full 0.x API guide |
| [`docs/`](docs/) | The documentation site, <https://ssdiskdb.js.org> (Docusaurus) |
| [`project-phases/`](project-phases/) | Build status, step checklists and session log for 1.0.0 |

## Links

- Documentation: <https://ssdiskdb.js.org>
- Integration guide for AI agents: <https://ssdiskdb.js.org/ai/>
- Blog post: <https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching>
- Developer profile: <https://manojgowda.in/>
- npm: <https://www.npmjs.com/package/@manojgowdain/ssdiskdb>
- JSR: <https://jsr.io/@manojgowdain/ssdiskdb>
- Source and issues: <https://github.com/manojgowdain/ssdiskdb>

## Development

```bash
cd engine && cargo build -p ssdb-server && cargo test --workspace   # the 1.0 server
cd node-sdk && npm ci && npm test                                    # the 1.0 Node.js client
cd legacy/node-0.x && npm ci && npm run build && npm test            # the 0.x library, CLI and dashboard
cd docs && npm ci && npm start                                       # documentation site on http://localhost:3000
```

### Testing everything

[`playwright/`](playwright/) tests the whole project in one run and one HTML
report. It starts the real server and dashboard on free ports in a temporary
folder, then:

- **`api`** checks the engine's HTTP API, Pub/Sub over HTTP (live streams,
  request/reply) and the dashboard's JSON API;
- **`dashboard`** drives the dashboard in Chromium: sign-in, every page, and
  the main task on each page;
- **`suites`** runs every existing suite as one test each: the engine (fmt,
  clippy, tests), every SDK, the dashboard and CLI, and the 14 conformance
  suites. A suite whose toolchain is missing is skipped with the reason.

```bash
npm --prefix dashboard/web ci && npm --prefix dashboard/web run build   # once: the UI the dashboard embeds
cd playwright && npm ci && npx playwright install chromium               # once
npm run test:api && npm run test:ui                                     # seconds
SSDB_E2E_STACK=0 npx playwright test --project=suites                   # every suite (long)
npx playwright test --project=suites --grep @python                     # one area: @engine @sdk @python @go @rust @java @dashboard @cli @conformance
npm run report                                                          # open the report
```

GitHub CI runs it on every push (job **Playwright (whole project)**) and
keeps the report as a build artifact. When code changes, its tests in
`playwright/` change in the same commit; see the
[plan](docs/superpowers/plans/2026-12-22-playwright-e2e.md).
