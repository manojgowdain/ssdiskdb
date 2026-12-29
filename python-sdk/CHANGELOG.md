# Changelog

## 1.0.1

- README: queues, topics, locks, leader election, `publish` and `request`. It said that publishing was not
  possible. No code changes.

## 1.0.0

- Job queues, event topics, locks and leader election: `db.queue(name)` (`add`, `process(handler, concurrency=4)`,
  ...), `db.topic(name)` (`publish`, `replay`, `group(name).consume(handler)`), `db.lock(name)`,
  `with db.with_lock(name)` and `db.elect_leader(group)`. `db.publish(subject, message)` and `db.request(...)`.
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
