---
title: "Run the SSDiskDB 0.5 Server with Node.js"
description: "Start the SSDiskDB 0.5 server from npm, keep it running in the background, allow applications, connect over gRPC, HTTP or Redis, and turn on TLS."
keywords: ["SSDiskDB 0.5 server", "ssdiskdb start", "SSDiskDB service install", "SSDiskDB gRPC Node.js"]
slug: /legacy/server/
sidebar_label: "Server"
sidebar_position: 4
---

A folder can be open in only one program. When several programs need the data, run the 0.5 server and let them connect.

## Start it {#start}

```bash
npm install @manojgowdain/ssdiskdb@0.5
npx ssdiskdb start --path ./data
```

| Port | For |
| --- | --- |
| 8971 | [Dashboard](/legacy/dashboard/) and HTTP |
| 8972 | gRPC |

**It listens on every network interface.** Add `--host 127.0.0.1` to accept only programs on this computer.

## Keep it running {#service}

```bash
npm install -g @manojgowdain/ssdiskdb@0.5
ssdiskdb service install
```

It now starts again after a crash or a restart, on Linux, macOS and Windows. The data is in `~/.ssdiskdb/data`. As a service it accepts only this computer, and also opens port 6379 for Redis clients.

```bash
ssdiskdb service status
ssdiskdb service logs --follow
ssdiskdb service uninstall   # keeps the data
```

Every option is in `ssdiskdb service --help`.

## Allow an application {#allow}

```bash
npx ssdiskdb server add my-app --path ./data
```

This prints an API key. Each name, like `my-app`, sees only its own keys.

```bash
npx ssdiskdb server list --path ./data
npx ssdiskdb server remove my-app --path ./data   # keeps its data
```

## Connect {#connect}

With the **0.5** package:

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb+grpc://<api-key>@localhost:8972/my-app"); // gRPC
// or: await connect("ssdiskdb://<api-key>@localhost:8971/my-app");          // HTTP
```

The [1.0 client](/connect/) also works with a 0.5 server. There, `ssdiskdb://` means gRPC, so the port is 8972.

## Redis clients {#redis}

```bash
npx ssdiskdb start --path ./data --resp-port 6379
```

```js
import { createClient } from "redis";

const client = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
await client.connect();
```

[Which Redis commands work](https://ssdiskdb.manojgowda.in/docs/resp/) is on the main website.

## TLS {#tls}

Without TLS, keys and data travel unencrypted. On a network you do not trust, start the server with a certificate:

```bash
npx ssdiskdb start --path ./data --tls-key key.pem --tls-cert cert.pem
```

This covers the dashboard, HTTP and gRPC. For a private certificate, give the 0.5 client the authority's file:

```js
import { readFileSync } from "node:fs";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  grpcTarget: "db.example.com:8972",
  apiKey: process.env.SSDISKDB_API_KEY,
  serverId: "my-app",
  grpcTls: { rootCert: readFileSync("ca.pem") },
});
```

## Start it from your own code {#code}

Your program keeps the folder open, and others can connect to it:

```js legacy
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("./data");
const address = await db.startGrpcServer({ host: "127.0.0.1", port: 0 }); // 0: any free port
console.log(address.startsWith("127.0.0.1:"));
await db.close(); // stops the server too
```

```text output
true
```

`startRespServer({ port })` does the same for Redis clients and `startDashboard(port)` for the dashboard.

## "Protobuf schema is missing" {#schema}

In 0.5.0, gRPC looks for one of its files in `node_modules` of the folder you start the program from. If your program uses `import` and starts somewhere else, `connect` and `startGrpcServer` throw `SSDiskDB protobuf schema is missing from this installation`. Do one of these:

- start it from your project folder, where `node_modules` is
- use `require`, or the HTTP address with port 8971
- connect with the [1.0 client](/connect/)

## Settings from the environment {#environment}

| Variable | Same as |
| --- | --- |
| `SSDISKDB_PORT`, `SSDISKDB_HOST`, `SSDISKDB_DATA_DIR` | `--port`, `--host`, `--path` |
| `SSDISKDB_CACHE_ENTRIES` | `--cache` |
| `SSDISKDB_USERNAME`, `SSDISKDB_PASSWORD` | The first dashboard account, if there is none |
| `SSDISKDB_TLS_KEY`, `SSDISKDB_TLS_CERT` | `--tls-key`, `--tls-cert` |
| `SSDISKDB_RESP_PORT`, `SSDISKDB_RESP_HOST`, `SSDISKDB_RESP_PASSWORD` | The `--resp-…` options |
