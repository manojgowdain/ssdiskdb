# Changelog

## 1.0.1

- README: queues, topics, locks, leader election, `Publish` and `Request`. It said that publishing was not possible.
  No code changes.

## 1.0.0

- Job queues, event topics, locks and leader election: `Client.Queue` (`Add`, `Process`, ...), `Client.Topic`
  (`Publish`, `Replay`, `Group(name).Consume`), `Client.Lock`, `Client.WithLock` and `Client.ElectLeader`.
  `Client.Publish` and `Client.Request`.
- **gRPC is the default transport.** `ssdiskdb://<api-key>@<host>[:<port>]/<server-id>` now means gRPC: TLS on
  port 443 without a port, otherwise the given port (the server's is 8972), with TLS except on this computer.
  `?tls=true` and `?tls=false` override that.
- **To keep HTTP**, pass `WithTransport(ssdiskdb.HTTP)` (or `HTTPS`), or write `ssdiskdb+http://` (or
  `ssdiskdb+https://`). In 0.x a plain `ssdiskdb://` URL meant HTTP on port 8971. `WithHTTPClient` needs one of these.
- `Client.ServerVersion` tells the server's version after the handshake.
- Needs Go 1.23, and depends on `google.golang.org/grpc` and `google.golang.org/protobuf`.

## 0.2.0

- `RateLimit(ctx, key, RateLimitOptions)` returns a `RateLimitResult` (`Allowed`, `Limit`, `Remaining`, `RetryAfter`, `ResetAfter`). Needs SSDiskDB 0.5.1 or later.

## 0.1.0

First release: a client for every data operation the server offers to remote clients, using the standard library only.
