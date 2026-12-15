# SSDiskDB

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
- **Remote access** over the HTTP API (OpenAPI 3.1), gRPC and the Redis
  protocol (RESP2 and RESP3), with per-application API keys and isolated
  namespaces; native clients for Node.js, Python and Go.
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
| [`sdk/`](sdk/) | The npm/JSR package: the library, the `ssdiskdb` CLI and the dashboard. Its [README](sdk/README.md) is the full API guide. |
| [`python-sdk/`](python-sdk/) | The Python client, on [PyPI](https://pypi.org/project/ssdiskdb/) (`pip install ssdiskdb`). |
| [`go-sdk/`](go-sdk/) | Working copy of the Go client, released from [ssdiskdb-go](https://github.com/manojgowdain/ssdiskdb-go) (`go get github.com/manojgowdain/ssdiskdb-go`). |
| [`docs/`](docs/) | The documentation site, <https://ssdiskdb.js.org> (Docusaurus). |
| `test.js` | An end-to-end test of every feature against a running server. Set `DB_URL` in `.env.local` (`ssdiskdb+grpc://…@localhost:8972/<id>` or `ssdiskdb://…@localhost:8971/<id>`), then run `node test.js`. |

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
cd sdk && npm ci && npm run build && npm test   # library, CLI and dashboard
cd docs && npm ci && npm start                  # documentation site on http://localhost:3000
```
