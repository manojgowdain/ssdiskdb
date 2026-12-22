# Changelog

## 1.0.0

- **gRPC is the default transport.** `ssdiskdb://<api-key>@<host>[:<port>]/<server-id>` now means gRPC: TLS on
  port 443 without a port, otherwise the given port (the server's is 8972), with TLS except on this computer.
  `?tls=true` and `?tls=false` override that.
- **To keep HTTP**, pass `transport="http"` (or `"https"`), or write `ssdiskdb+http://` (or `ssdiskdb+https://`).
  In 0.x a plain `ssdiskdb://` URL meant HTTP on port 8971.
- New options `transport`, `root_certificates`, `private_key` and `certificate_chain`.
- `server_version` tells the server's version after the handshake.
- New dependencies: `grpcio` and `protobuf`.

## 0.2.0

- `rate_limit(key, *, limit, period_ms, burst=None, cost=1)` returns a `RateLimitResult`
  (`allowed`, `limit`, `remaining`, `retry_after`, `reset_after`). Needs SSDiskDB 0.5.1 or later.

## 0.1.0

First release.

- `SSDiskDB`, a thread-safe synchronous client with keep-alive connections.
- `AsyncSSDiskDB`, the same API for asyncio, running the synchronous client in worker threads.
- Every data operation the server offers to remote clients.
