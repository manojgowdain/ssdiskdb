# SSDiskDB client for Node.js, Bun and Deno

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

Add `?tls=true` or `?tls=false` to override that choice. The older forms
still work:

| URI | Transport |
|---|---|
| `ssdiskdb+grpc://<api-key>@<host>:<port>/<server-id>` | gRPC, plaintext unless `?tls=true` (as in 0.x) |
| `ssdiskdb+http://<api-key>@<host>:8971/<server-id>` | HTTP, the 0.x transport (`/api/rpc`) |
| `ssdiskdb+https://<api-key>@<host>/<server-id>` | HTTPS |

Create the API key and server ID in the SSDiskDB dashboard (Allowed servers),
or with the `ssdiskdb` command-line tool. Connection errors and
`redactConnectionString(uri)` never show the API key.

Browsers do not run this package. Call the REST API (`/v1`) from your backend,
and keep the API key out of public JavaScript.

## Coming from 0.x

0.x could open a database folder inside your process (`connect("./folder")`,
`new SSDiskDB()`). 1.x cannot: run `ssdiskdb-server` and connect with its URL.
Those calls now throw an error that says so. Applications that need the
embedded database can stay on 0.x, which remains on npm.

In 0.x, `ssdiskdb://…` meant HTTP (port 8971). In 1.x it means gRPC (port
8972): change the port, or write `ssdiskdb+http://…` to keep HTTP. The
[upgrade guide](https://ssdiskdb.js.org/guides/upgrade-to-1-0/#node-sdk) has
before and after examples.

License: Apache-2.0
