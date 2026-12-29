# SSDiskDB client for Node.js, Bun and Deno

> **1.0 is only a client: it needs a running SSDiskDB server.** To open a folder inside your
> Node.js process, or to run the 0.5 server and its `ssdiskdb` command from npm, install 0.5:
> `npm install @manojgowdain/ssdiskdb@0.5`. The 1.0 server is a
> [preview](https://ssdiskdb.manojgowda.in/docs/ssdiskdb-1-0/); see the
> [upgrade guide](https://ssdiskdb.js.org/guides/upgrade-to-1-0/).

[![CI](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml/badge.svg)](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml)

Persistent Storage. Intelligent Caching.

`@manojgowdain/ssdiskdb` 1.x connects your application to an SSDiskDB server
(`ssdiskdb-server`) over gRPC or HTTP. It is only a client: it has no storage
engine, no server and no dashboard, and no native modules.

```ts
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@db.example.com/<server-id>");
await db.set("user:1", { name: "Asha" }, { ttl: 60_000 });
console.log(await db.get("user:1")); // { name: "Asha" }
await db.close();
```

## Connection URIs

`ssdiskdb://<api-key>@<host>/<server-id>` uses gRPC:

| Host | Connection |
|---|---|
| `db.example.com` (no port) | gRPC over TLS on port 443, through your HTTPS/HTTP2 ingress |
| `127.0.0.1:8972`, `localhost:8972`, `[::1]:8972` | gRPC in plaintext, straight to the engine's gRPC port |
| `db.internal:8972` (any other host with a port) | gRPC over TLS on that port |

Add `?tls=true` or `?tls=false` to override that choice.

### HTTP or HTTPS instead of gRPC

gRPC is the default, so the URI needs no `+grpc`. To use the REST API (the
engine's HTTP port, 8971) instead, keep the same URI and pass `type`:

```ts
const db = await connect("ssdiskdb://<api-key>@127.0.0.1:8971/<server-id>", { type: "http" });
const remote = await connect("ssdiskdb://<api-key>@db.example.com/<server-id>", { type: "https" });
```

| `type` | Transport |
|---|---|
| `"grpc"` (default in Node.js, Bun and Deno) | gRPC, as in the table above |
| `"http"` | HTTP at `http://<host>[:port]` |
| `"https"` | HTTPS at `https://<host>[:port]` |

The older forms still work. A `type` that disagrees with one of them is an
error:

| URI | Transport |
|---|---|
| `ssdiskdb+grpc://<api-key>@<host>:<port>/<server-id>` | gRPC, plaintext unless `?tls=true` (as in 0.x) |
| `ssdiskdb+http://<api-key>@<host>:8971/<server-id>` | HTTP, the 0.x transport (`/api/rpc`) |
| `ssdiskdb+https://<api-key>@<host>/<server-id>` | HTTPS |

Create the API key and server ID in the SSDiskDB dashboard (Allowed servers),
or with the `ssdiskdb` command-line tool. Connection errors and
`redactConnectionString(uri)` never show the API key.

### In a browser

Browsers cannot open gRPC connections. Bundlers (Vite, webpack, esbuild) pick
the package's browser build, which has no gRPC code; it is also
`@manojgowdain/ssdiskdb/browser`. There the default `type` is `"https"`
(`"http"` for `localhost` and `127.0.0.1`), and `type: "grpc"` throws an
error. Binary values come back as `Uint8Array` instead of `Buffer`.

```ts
import { connect } from "@manojgowdain/ssdiskdb"; // the browser build, in a browser bundle
const db = await connect("ssdiskdb://<api-key>@db.example.com/<server-id>"); // HTTPS
```

The engine must allow the page's origin: start it with
`--cors-origins https://your.app` (or `SSDISKDB_CORS_ORIGINS`). An API key in
browser code is visible to everyone who opens the page, so give the browser a
key of its own (its own server ID) that you can block or reissue, and keep
other keys on your servers.

### Redis clients

Redis libraries do not use this package or `ssdiskdb://`: they connect to the
engine's Redis (RESP) listener with `redis://` (or `rediss://` with TLS), for
example `redis://127.0.0.1:6379` when the engine runs with `--resp-port 6379`.

## Queues, topics, locks and messages

These need a 1.0 server. Times are milliseconds.

```ts
// A job queue: a returned value completes the job, an error fails the attempt
const emails = db.queue("emails");
await emails.add({ to: "asha" }, { attempts: 3, jobId: "welcome-asha" }); // an ID that exists adds nothing
const worker = emails.process(async (job) => console.log(job.data.to), { concurrency: 4 });
await worker.stop(); // when your program ends: finishes the work in hand

// A lock, renewed until the function ends
await db.withLock("invoice-42", async (lease) => console.log(lease.token), { wait: 5_000 });

// Live messages
const subscription = await db.subscribe("news.*", (message, subject) => console.log(subject, message));
await db.publish("news.sport", "goal");
subscription.unsubscribe();
```

`db.topic(name)` is an event topic with consumer groups, and `db.electLeader(group)` elects one
leader. The [API reference](https://ssdiskdb.js.org/api/) has every method. `MULTI`/`EXEC` is
not available to this client: use `atomic()`.

## Coming from 0.x

0.x could open a database folder inside your process (`connect("./folder")`,
`new SSDiskDB()`). 1.x cannot: run `ssdiskdb-server` and connect with its URL.
Those calls now throw an error that says so. Applications that need the
embedded database can stay on 0.x, which remains on npm.

In 0.x, `ssdiskdb://…` meant HTTP (port 8971). In 1.x it means gRPC (port
8972): change the port, or pass `{ type: "http" }` (or write `ssdiskdb+http://…`) to keep HTTP. The
[upgrade guide](https://ssdiskdb.js.org/guides/upgrade-to-1-0/#node-sdk) has
before and after examples.

License: Apache-2.0
