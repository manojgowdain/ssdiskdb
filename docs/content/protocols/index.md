---
title: "SSDiskDB Protocols: HTTP, gRPC, Redis and Native"
description: "Every way to reach SSDiskDB data: the embedded Node.js API, HTTP and HTTPS, gRPC, the Redis protocol for Redis libraries, and native Python and Go clients."
keywords: ["SSDiskDB protocols","SSDiskDB HTTP API","SSDiskDB gRPC API","Redis protocol compatible database","which protocols does SSDiskDB support","connect to SSDiskDB from any language"]
slug: /protocols/
---

SSDiskDB is one storage engine with several doors. Each door reaches the same data with the same operations, so you can write a key from a Python service, read it with a Redis library in another, and watch it change in the dashboard.

## Choose a protocol {#choose}

| You have | Use | Port |
| --- | --- | --- |
| A Node.js app, and no server yet | The [embedded API](/sdks/nodejs/): the database runs inside your process | none |
| A Node.js, Python or Go app | The native client for [Node.js](/sdks/nodejs/), [Python](/sdks/python/) or [Go](/sdks/go/) | 8971 |
| Code that already uses Redis | The [Redis protocol](/resp/), with your Redis library unchanged | 6379 |
| Any other language or tool | The [HTTP API](/rest-api/), or [gRPC](/grpc/) if you already use it | 8971, 8972 |
| A terminal | The [command line](/cli/) | |
| A browser | The [dashboard](/dashboard/) | 8971 |

All of them sign in the same way, as a server ID with its API key, and see that server ID's own namespace. The [API overview](/api/#authentication) shows how each sends them.

## What each one offers {#coverage}

| | HTTP API | gRPC | Redis protocol | Native clients |
| --- | --- | --- | --- | --- |
| All 94 data operations | yes | yes (`Call`) | as Redis commands | yes |
| Values keep their type (numbers, objects, bytes) | yes | yes | text and bytes | yes |
| Publish and subscribe | no | no | yes | Node.js embedded |
| Blocking reads (`BLPOP`, `XREAD BLOCK`) | no | no | yes | no |
| `WATCH`, `MULTI`, `EXEC` | no | no | yes | `atomic()` and `cas()` instead |
| TLS | HTTPS | yes | `rediss://` | yes |
| Description file | OpenAPI 3.1 | `.proto` | Redis command docs | type hints |

Everything is in the [API reference](/api/), with an example for each protocol and the answer a real server gave.

## Ports {#ports}

| Port | Serves | Turned on by |
| --- | --- | --- |
| 8971 | Dashboard, HTTP API, HTTP RPC, health and metrics | `ssdiskdb start` and the service (`--port`) |
| 8972 | gRPC | the same (`--grpc-port`) |
| 6379 | Redis protocol | the [background service](/guides/run-in-background/), or `--resp-port` |

The Redis port listens only on the server's own machine unless you set `--resp-host`, which also needs a password and TLS.

## Frequently asked questions {#faq}

### Does SSDiskDB have a REST API? {#faq-1}

Yes: the [HTTP API](/rest-api/), with an OpenAPI description, `GET` for reads and a key resource you can `GET`, `PUT` and `DELETE`.

### Can I use my Redis client? {#faq-2}

Yes. node-redis, ioredis and redis-py are tested; see [Redis compatibility](/resp/) for the commands and the differences.

## Related documentation {#related}

- [API reference](/api/)
- [HTTP API](/rest-api/)
- [gRPC](/grpc/)
- [Redis compatibility](/resp/)
- [SDKs](/sdks/)
