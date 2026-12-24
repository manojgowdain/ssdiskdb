---
title: "SSDiskDB SDKs: Node.js, Python, Go, Rust and Java"
description: "Official SSDiskDB clients for Node.js, Python, Go, Rust and Java, plus how every other language connects through the HTTP API, gRPC or its own Redis library."
keywords: ["SSDiskDB SDKs","SSDiskDB Node.js client","SSDiskDB Python client","SSDiskDB Go client","SSDiskDB Rust client","SSDiskDB Java client","which languages does SSDiskDB support","SSDiskDB client libraries"]
slug: /sdks/
---

SSDiskDB has official clients for five languages, and every other language can use HTTP, gRPC or a Redis library. All of them reach the same data and the same 94 operations.

## Official clients {#official}

:::note What is published today
- **Node.js, Bun and Deno:** 1.0.0, a client only. The 0.5 server and embedded database are `@manojgowdain/ssdiskdb@0.5`.
- **Python and Go:** a 1.0 release candidate: `pip install --pre ssdiskdb`, `go get github.com/manojgowdain/ssdiskdb-go@v1.0.0-rc.1`. Without a version you get 0.1.0, where `ssdiskdb://` means HTTP on port **8971**.
- **Rust and Java:** not published yet; build them from [the repository](https://github.com/manojgowdain/ssdiskdb).
:::

| Client | Install | Transports |
| --- | --- | --- |
| [Node.js and TypeScript](/sdks/nodejs/) | `npm install @manojgowdain/ssdiskdb` (also JSR for Deno) | gRPC, HTTP, HTTPS |
| [Python](/sdks/python/) 3.9+ ([PyPI](https://pypi.org/project/ssdiskdb/)) | `pip install ssdiskdb` | gRPC, HTTP, HTTPS |
| [Go](/sdks/go/) 1.23+ ([pkg.go.dev](https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go)) | `go get github.com/manojgowdain/ssdiskdb-go` | gRPC, HTTP, HTTPS |
| [Rust](/sdks/rust/) 1.88+ | with 1.0: `cargo add ssdiskdb` | gRPC, HTTP, HTTPS |
| [Java](/sdks/java/) 25+ | with 1.0, Maven: `io.github.manojgowdain:ssdiskdb` | gRPC, HTTP, HTTPS |

All of them connect with the same address, `ssdiskdb://<api-key>@host:8972/<server-id>`, use gRPC unless you choose HTTP or HTTPS, keep the type of your values (numbers, objects, bytes), and work inside the server ID's namespace. None repeats a write whose outcome is unknown. See [Connection strings](/guides/connection-strings/).

## Every other language {#other}

| Use | When |
| --- | --- |
| [HTTP API](/rest-api/) | Any language with an HTTP library. An OpenAPI description lets you generate a client. |
| [gRPC](/grpc/) | Your services already use gRPC. Generate stubs from the proto file. |
| [Redis protocol](/resp/) | Your language has a Redis library, which almost every language does: StackExchange.Redis for .NET, Jedis or Lettuce for Java, redis-rs for Rust, Predis or phpredis for PHP. |

The [API reference](/api/) shows each operation over HTTP, gRPC, the Redis protocol and in each official client.

## Frequently asked questions {#faq}

### Is there a Python client? {#faq-1}

Yes: `pip install ssdiskdb` installs the [Python client](/sdks/python/), with a synchronous and an asyncio API. redis-py works too.

### Is there a Go client? {#faq-2}

Yes: `go get github.com/manojgowdain/ssdiskdb-go` installs the [Go client](/sdks/go/). go-redis can also connect over the Redis protocol.

### Is the Node.js package written in TypeScript? {#faq-3}

Yes. It ships type declarations and works from JavaScript and TypeScript.

## Related documentation {#related}

- [API reference](/api/)
- [Node.js client](/sdks/nodejs/)
- [Python client](/sdks/python/)
- [Go client](/sdks/go/)
- [Rust client](/sdks/rust/)
- [Java client](/sdks/java/)
- [Protocols](/protocols/)
