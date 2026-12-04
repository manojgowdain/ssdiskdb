# SSDiskDB

**What if your server's SSD could become your cache?**

SSDiskDB is a disk-backed key-value database and cache for Node.js, built on
LevelDB. It keeps your data on the server's SSD/NVMe instead of in RAM, so the
cache can be much larger than memory and survives restarts.

- **Documentation:** <https://ssdiskdb.js.org>
- **For AI agents:** <https://ssdiskdb.js.org/ai/>
- **npm:** [`@manojgowdain/ssdiskdb`](https://www.npmjs.com/package/@manojgowdain/ssdiskdb)
- **JSR:** [`@manojgowdain/ssdiskdb`](https://jsr.io/@manojgowdain/ssdiskdb)
- **Blog post:** [SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching)
- **Author:** [Manoj Gowda](https://manojgowda.in/), developer profile
- **License:** Apache-2.0

## Why

The usual way to cache is:

```
Application → Redis / RAM → Database
```

RAM is very fast, but it gets expensive as the cached data grows. SSDiskDB asks
a different question: which data actually needs RAM, and which can live on fast
persistent storage?

```
Application → SSDiskDB → optional in-memory LRU cache → LevelDB → SSD / NVMe
```

- **RAM** for the hottest keys, through an optional LRU cache that you size.
- **SSD** for the larger body of reusable data.
- **Your primary database** stays the source of truth.

SSDiskDB doesn't replace Redis or your primary database. It's another option
when you want persistent, disk-backed caching and storage without fitting the
whole data set in RAM. It isn't a drop-in Redis replacement either: its Redis
command support is a limited subset. See the
[compatibility notes](https://ssdiskdb.js.org/reference/#compatibility).

Read the story behind it in the blog post
[SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching).

## Quick start

```bash
npm install @manojgowdain/ssdiskdb
```

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  storagePath: "./data/ssdiskdb",
  cache: { enabled: true, maxEntries: 10_000 } // optional: keep hot keys in RAM
});

await db.set("user:42", { name: "Ada" }, { ttl: 60_000 }); // expires in 60 s
console.log(await db.get("user:42")); // { name: "Ada" }
await db.close();
```

### Use it as a cache in front of your database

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

On Linux or macOS you can also install it with
`curl -fsSL https://ssdiskdb.js.org/install.sh | bash`, or run it with Docker:
`curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash`. See
[Install and run](https://ssdiskdb.js.org/reference/#installation) for every
method.

Register each app that connects. The command prints its API key once:

```bash
npx ssdiskdb server add app-server
```

The app then connects over gRPC (port 8972) with that key, or over HTTP RPC
with `ssdiskdb://<api-key>@localhost:8971/app-server`:

```js
const db = await connect("ssdiskdb+grpc://<api-key>@localhost:8972/app-server");
```

### Using an AI coding agent?

Ask it to read the integration guide written for agents:

```text
Read https://ssdiskdb.js.org/ai/ and integrate SSDiskDB into this project.
```

## Features

- **Data types:** strings and counters, hashes, lists, sets, sorted sets, JSON
  documents, streams, geospatial sets, bitmaps and exact-count sets.
- **TTL** in milliseconds on keys of any type, stored on disk so it survives
  restarts.
- **Optional in-memory LRU cache** in front of LevelDB for hot keys.
- **Bulk operations and scans:** `mget`, `mset`, `batch`, prefix scans and
  paged key listing.
- **Remote access** over HTTP RPC and gRPC, with an API key and an isolated
  namespace for each connecting server, plus a limited RESP2 (Redis protocol)
  listener.
- **Security:** password-protected dashboard accounts with admin, senior and
  junior roles, TLS for the dashboard, gRPC and RESP, and per-server API keys.
- **Dashboard and CLI** to browse keys, run operations and manage servers and
  accounts.
- **Docker** deployment with Docker Compose.

## Repository layout

| Folder | What it holds |
| --- | --- |
| [`sdk/`](sdk/) | The npm/JSR package: the library, the `ssdiskdb` CLI and the dashboard. Its [README](sdk/README.md) is the full API guide. |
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
