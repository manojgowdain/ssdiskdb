# SSDiskDB client for Node.js, Bun and Deno

[![CI](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml/badge.svg)](https://github.com/manojgowdain/ssdiskdb/actions/workflows/ci.yml)

Persistent Storage. Intelligent Caching.

`@manojgowdain/ssdiskdb` 1.x connects your application to an SSDiskDB server
(`ssdiskdb-server`) over gRPC or HTTP. It is only a client: it has no storage
engine, no server and no dashboard, and no native modules.

```ts
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb+grpc://<api-key>@127.0.0.1:8972/<server-id>");
await db.set("user:1", { name: "Asha" }, { ttl: 60_000 });
console.log(await db.get("user:1")); // { name: "Asha" }
await db.close();
```

Connection URIs:

| URI | Transport |
|---|---|
| `ssdiskdb+grpc://<api-key>@<host>:<port>/<server-id>` | gRPC (engine port 8972) |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | HTTP (engine port 8971) |
| `ssdiskdb+https://<api-key>@<host>/<server-id>` | HTTPS |

Create the API key and server ID in the SSDiskDB dashboard (Allowed servers),
or with the `ssdiskdb` command-line tool.

## Coming from 0.x

0.x could open a database folder inside your process (`connect("./folder")`,
`new SSDiskDB()`). 1.x cannot: run `ssdiskdb-server` and connect with its URL.
Those calls now throw an error that says so. Applications that need the
embedded database can stay on 0.x, which remains on npm.

License: Apache-2.0
