# Changelog

## 0.2.0

- `rate_limit(key, *, limit, period_ms, burst=None, cost=1)` returns a `RateLimitResult`
  (`allowed`, `limit`, `remaining`, `retry_after`, `reset_after`). Needs SSDiskDB 0.5.1 or later.

## 0.1.0

First release.

- `SSDiskDB`, a thread-safe synchronous client with keep-alive connections.
- `AsyncSSDiskDB`, the same API for asyncio, running the synchronous client in worker threads.
- Every data operation the server offers to remote clients.
