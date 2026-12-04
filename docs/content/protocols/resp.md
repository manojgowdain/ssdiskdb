---
title: "SSDiskDB RESP2 Listener"
description: "Learn how to enable SSDiskDB's optional limited RESP2 listener, which command families it accepts, and the authentication and TLS rules."
keywords: ["SSDiskDB RESP2","RESP2 server for Node.js","Redis protocol subset","SSDiskDB RESP listener","connect a RESP2 client to SSDiskDB","configure SSDiskDB RESP TLS and password"]
slug: /resp/
sidebar_position: 4
---

SSDiskDB includes an optional RESP2 listener that accepts a subset of Redis-style array and bulk-string commands. It is an adapter over SSDiskDB data, not a claim of full Redis protocol or command compatibility.

## How it works {#how-it-works}

Start the listener only when needed. It binds to loopback by default; a non-loopback bind requires both a password and TLS certificates. The server processes commands from the implemented RESP subset, including `SET` with `NX`/`XX`/`GET`/`EX`/`PX`/`KEEPTTL`, `MSET`, multi-pair `ZADD`, and inline commands typed into `nc`. A connection that sends an HTTP request line or `Host:` header is closed before anything else it sent runs, so a web page cannot use the listener. `TTL` answers in seconds, as Redis does. The [reference](/reference/#compatibility) lists every command.

## Example {#example}

```js
const db = await connect({ storagePath: "./data", startRespServer: true,
  resp: { host: "127.0.0.1", port: 6380 } });
```

## Limitations and trade-offs {#limitations}

RESP3, Redis ACL, full handshake/command coverage, and RESP Pub/Sub subscriptions are absent; `SUBSCRIBE` answers `ERR SUBSCRIBE is not supported; use the Node API`. Non-loopback listeners require password and TLS. Validate each client command against the supported list before migrating workloads.

## Frequently asked questions {#faq}

### Is SSDiskDB Redis-compatible? {#faq-1}

No. RESP2 coverage is limited and SSDiskDB does not promise Redis command, persistence, or operational compatibility.

### Can RESP bind publicly without TLS? {#faq-2}

No. Non-loopback listener startup requires both a password and TLS certificates.

## Related documentation {#related}

- [SSDiskDB Protocols](/protocols/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [SSDiskDB as a Redis Alternative](/use-cases/redis-alternative/)
- [SSDiskDB Architecture](/architecture/)
