---
title: "SSDiskDB gRPC API: Typed RPCs and the Call RPC"
description: "Reach every SSDiskDB operation over gRPC from any language: the proto file, sign-in metadata, typed RPCs, the Call RPC for everything, TLS and grpcurl."
keywords: ["SSDiskDB gRPC","gRPC key value database","SSDiskDB protobuf API","gRPC database authentication","SSDiskDB grpcurl","SSDiskDB gRPC TLS"]
slug: /grpc/
sidebar_position: 2
---

SSDiskDB serves gRPC on port 8972 by default. Every data operation is available: the most common ones as typed RPCs with Protocol Buffers messages, and all 94 through one RPC, `Call`. Any language with gRPC support can use it, with stubs generated from the proto file.

## The service {#service}

The service definition is `proto/ssdiskdb.proto`, in the npm package and in the [repository](https://github.com/manojgowdain/ssdiskdb/blob/main/legacy/node-0.x/proto/ssdiskdb.proto). Its package is `ssdiskdb.v1` and its service `SSDiskDB`.

| RPC | What it does |
| --- | --- |
| `Get`, `Set`, `Delete`, `Exists` | One string key. `Set` takes an optional TTL in milliseconds (`has_ttl`, `ttl_ms`). |
| `Incr`, `Expire`, `TTL`, `Persist` | Counters and expiry. |
| `MGet`, `MSet`, `MDelete`, `Batch` | Several string keys in one atomic step. |
| `HashGet`, `HashSet`, `HashDelete` | One hash field. |
| `ZGet`, `ZSet`, `ZDelete` | One sorted-set member. |
| `Scan`, `GetAllKeysPage`, `StreamScan`, `GetAllKeys` | Walk through keys. `StreamScan` sends them as a server stream. |
| `Stats`, `Flush`, `Handshake` | Counters, emptying the namespace, and a sign-in check. |
| `Call` | Any operation by name, such as `zrevrange`, `xadd` or `jsonset`. |

Typed RPCs carry values in a `Value` message: `encoding` is `JSON` with the JSON text as `payload`, or `BYTES` with the raw bytes.

`Call` takes the operation name and its arguments as a JSON array in a string, and answers with the result as JSON text:

```protobuf
message CallRequest { string method = 1; string args_json = 2; }
message CallResponse { string result_json = 1; }
```

The arguments are the same as everywhere else: the [API reference](/api/) shows the `Call` request and the answer of every operation in its gRPC tab.

## Sign in {#authentication}

Send two metadata entries with every call:

| Metadata | Value |
| --- | --- |
| `authorization` | `Bearer <api-key>` |
| `x-ssdiskdb-server-id` | the server ID, such as `my-app` |

Create a server ID and its key with `ssdiskdb server add my-app` on the database server, or under **Allowed servers** in the dashboard. Calls work inside that server ID's namespace. A missing key answers `UNAUTHENTICATED`; a wrong one, or a blocked server ID, `PERMISSION_DENIED`.

## From the command line {#grpcurl}

[grpcurl](https://github.com/fullstorydev/grpcurl) calls any RPC with the proto file:

```bash
grpcurl -plaintext -proto ssdiskdb.proto \
  -H "authorization: Bearer $API_KEY" -H "x-ssdiskdb-server-id: my-app" \
  -d '{"method": "hgetall", "args_json": "[\"profile:1\"]"}' \
  localhost:8972 ssdiskdb.v1.SSDiskDB/Call
```

The server does not offer reflection, so pass `-proto` (or `-import-path` and `-proto`) each time.

## From Node.js {#nodejs}

The Node.js client speaks gRPC itself. Give it an `ssdiskdb+grpc://` address, or the target and credentials:

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(`ssdiskdb+grpc://${process.env.API_KEY}@db.internal:8972/my-app`);
await db.zset("scores", "asha", 10);
console.log(await db.zrevrange("scores", 0, 9, { withScores: true }));
await db.close();
```

Every method of the client works over gRPC.

## From other languages {#languages}

Generate stubs from `ssdiskdb.proto` with your language's gRPC tools, then call `Call` with the metadata above. In Python with grpcio:

```bash
python -m grpc_tools.protoc -I . --python_out=. --grpc_python_out=. ssdiskdb.proto
```

```python
import json, os
import grpc
import ssdiskdb_pb2, ssdiskdb_pb2_grpc

channel = grpc.insecure_channel("localhost:8972")
stub = ssdiskdb_pb2_grpc.SSDiskDBStub(channel)
metadata = [("authorization", "Bearer " + os.environ["API_KEY"]), ("x-ssdiskdb-server-id", "my-app")]

reply = stub.Call(ssdiskdb_pb2.CallRequest(method="incrby", args_json=json.dumps(["views", 5])), metadata=metadata)
print(json.loads(reply.result_json))
```

The same pattern works in Go, Java, C#, Rust, PHP and any other language with gRPC. For Python and Go there are also [native clients](/sdks/) over HTTP, which need no generated code.

## TLS {#tls}

Start the server with a certificate, and gRPC uses TLS on the same port as the HTTPS dashboard does on its own:

```bash
ssdiskdb start --tls-cert cert.pem --tls-key key.pem
```

Clients then use TLS credentials instead of `-plaintext` or `insecure_channel`. For a private certificate authority, give the client its certificate (Node.js: the `grpcTls` option). Plain gRPC sends the API key unencrypted: use it only on a network you trust. See [TLS and HTTPS](/security/tls/).

## Limits {#limits}

- Messages can be up to 16 MiB.
- Publish and subscribe is not part of the gRPC service. Use the [Redis protocol](/resp/) for it.
- Maintenance, such as backups and compaction, is not either. Use the [dashboard](/dashboard/) or the [command line](/cli/) on the database server.

## Frequently asked questions {#faq}

### Typed RPC or Call? {#faq-1}

Both reach the same operations. Typed RPCs give you generated message types for the common calls; `Call` covers everything with one RPC and the same arguments as the [HTTP API](/rest-api/).

### Why does my call fail with PERMISSION_DENIED? {#faq-2}

The server ID and API key don't match an allowed server, or the server ID is blocked. Check both under **Allowed servers** in the dashboard, or with `ssdiskdb server list`.

## Related documentation {#related}

- [API reference: every operation](/api/)
- [Connect to SSDiskDB using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
- [TLS and HTTPS](/security/tls/)
- [Authentication and API keys](/security/authentication/)
- [HTTP API](/rest-api/)
