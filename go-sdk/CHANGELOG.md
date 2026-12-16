# Changelog

## 0.2.0

- `RateLimit(ctx, key, RateLimitOptions)` returns a `RateLimitResult` (`Allowed`, `Limit`, `Remaining`, `RetryAfter`, `ResetAfter`). Needs SSDiskDB 0.5.1 or later.

## 0.1.0

First release: a client for every data operation the server offers to remote clients, using the standard library only.
