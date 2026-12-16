# Rate limiting in SSDiskDB: design

Date: 2026-12-16 · Status: approved in conversation; written up for review

## Intent

SSDiskDB users who want to limit requests (per user, per IP, per API key)
currently copy a recipe (`docs/content/how-to/rate-limit-requests-*.mdx`): an
`incr` on `rate:<user>:<minute>`, then an `expire`. The user wants a
**ready-made rate-limit feature in every SDK**, and wants limits to be
**visible on the dashboard**. Because SSDiskDB is shared by every server that
connects to it and keeps data on disk, a limit holds across all app servers and
survives restarts. A Redis-based limiter needs Lua for this, and SSDiskDB doesn't
run Lua scripts.

## Goals

- One operation, `rateLimit`, that checks and records a request in one atomic step.
- Available everywhere SSDiskDB operations are: Node.js (embedded and remote),
  gRPC, HTTP `/v1`, the CLI (`db call`), Python (sync and asyncio) and Go.
- Smooth limits with an optional burst, and an exact "retry after" for
  `Retry-After` headers.
- Limits appear on the dashboard: as keys on the Keys page, and as activity on
  the Overview page.
- Idle limits clean themselves up; no background job and no stored request log.

## Non-goals

- Redis protocol support (a `CL.THROTTLE`-like command). Not in this version.
- Limits configured once on the server and enforced on other operations, i.e.
  SSDiskDB rate-limiting its own clients.
- Distributed locks (a separate, later topic).
- Per-key statistics that survive a restart.

## Anti-goals

- A limiter that lets more requests through than configured under concurrency
  (two servers calling at once must never both get the last slot).
- Storage that grows with the request rate (no record per request).
- A counter that never expires because a process stopped mid-update (today's recipe can do this).

## Approaches considered

| Approach | Behaviour | Trade-off |
|---|---|---|
| A. Fixed window | "N per minute", counter resets each minute | Simplest; lets 2× N through across a window boundary |
| B. Sliding log | Exact count of the last period from a sorted set of timestamps | Exact, but stores one entry per request; heavy at high limits |
| **C. Token bucket (GCRA)** | "N per period, bursts up to B" | One small record per key, O(1), exact `retryAfter`; slightly harder to explain |

**Chosen: C (GCRA).** The user delegated the choice. It stays cheap at any
limit, gives exact retry times, and with `burst` defaulting to `limit` it
behaves like the familiar "N per period".

## The operation

```ts
rateLimit(key: string, options: {
  limit: number;    // requests allowed per period (integer ≥ 1)
  period: number;   // period in milliseconds (integer ≥ 1)
  burst?: number;   // most requests at once (integer ≥ 1, default: limit)
  cost?: number;    // how many requests this call counts as (integer ≥ 0, default 1)
}): Promise<{
  allowed: boolean;
  limit: number;      // echoes `limit`
  remaining: number;  // requests that would be allowed right now after this call
  retryAfter: number; // ms until this call would be allowed; 0 when allowed
  resetAfter: number; // ms until the bucket is full again (remaining = burst)
}>
```

- `cost: 0` checks without consuming (a "peek").
- A call is refused when `cost > burst`: `allowed: false`, `retryAfter: -1`
  (it can never succeed), and nothing is stored.
- Invalid options (non-integer, < 1, non-finite, `burst` < 1) are a `RangeError`
  (HTTP 400 / gRPC `INVALID_ARGUMENT`), like other operations.
- A refused call changes nothing, not even the stored settings. Only an allowed call writes. *(My call: keeps refusals free of disk writes; the dashboard shows new settings after the next allowed call.)*
- In read-only mode, and during restore or import, `rateLimit` fails like every other write (`ReadOnlyError`; HTTP 503, gRPC `UNAVAILABLE`), including `cost: 0` peeks. The docs tell apps to decide whether to let traffic through or block it when the call fails. *(My call: read-only mode is an operator action and rare; a special case in the write guard is not worth it.)*

### Algorithm (GCRA)

`emission = period / limit` (ms per request), `tolerance = emission × burst`.
Stored value: the theoretical arrival time `tat` (ms since epoch).

```
now = Date.now()
tat = stored ?? now
tat = max(tat, now)
newTat = tat + emission × cost
allowAt = newTat − tolerance
if now < allowAt:  allowed = false, retryAfter = ceil(allowAt − now), store nothing
else:              allowed = true,  store newTat with TTL = ceil(newTat − now)
remaining = floor((tolerance − (resultTat − now)) / emission)   // resultTat = newTat if allowed, else tat
resetAfter = max(0, ceil(resultTat − now))
```

The record's TTL equals `resetAfter`, so a full bucket has no record (a missing
key means "full"). All arithmetic is in milliseconds as floats; returned numbers
are integers.

### Storage

- New data prefix **`rl:`** (`rl:<name>`, in a remote namespace
  `client:<server ID>:rl:<name>`). Add it to `DATA_PREFIXES` in `core/keys.ts`.
- Value: `{ tat: number, limit: number, period: number, burst: number }`. The
  settings are kept so the dashboard can show "87 of 100 left" without the caller.
- If an allowed call uses different settings than the stored ones, the new settings
  win and are stored (no error); `tat` carries over.
- Runs under the core's per-key lock (`withKeyLock`), like `incr`, so concurrent
  calls through any transport are serialised. One LevelDB write per allowed call.
- A rate-limit key is its own type. `type()` returns `"ratelimit"`; `del`,
  `exists`, `ttl`, `expire`, `persist`, `keys`, `scanKeys({ type: "ratelimit" })`,
  `dbsize`, `getAllKeysPage({ type: "ratelimit" })`, backup/restore,
  export/import and `flush` cover it like the other types. `del` resets a limit.
  `persist` on one is allowed but pointless (the next allowed call sets the TTL again).

### Where it's added

| Place | Change |
|---|---|
| `sdk/core/index.ts` | `rateLimit` on `DatabaseCore`, the local and remote clients and the `SSDiskDBClient` interface; types `RateLimitOptions`, `RateLimitResult` exported |
| `sdk/core/operation-catalog.ts` | `{ name: "rateLimit", category: "Rate limiting", readOnly: false, exampleArgs: ["api:user:1", { limit: 100, period: 60000 }] }`. This gives HTTP `/v1/rateLimit`, gRPC `Call`, `ssdiskdb db call`, OpenAPI and the dashboard's Data Operations panel |
| `sdk/core/operation-docs.ts` | Description, arguments and answer for `GET /v1` and OpenAPI |
| `sdk/core/metrics.ts` | In memory: total checks and refusals in `stats()` (process-wide, like the other counters); per-key refusal counts kept separately and **not** in `stats()` (see Dashboard) |
| `sdk/core/namespace.ts` | `rateLimit` scoped to the caller's namespace, like the other key operations |
| `python-sdk` | `rate_limit(key, *, limit, period_ms, burst=None, cost=1) -> RateLimitResult` (NamedTuple) on `SSDiskDB` and `AsyncSSDiskDB`; `period_ms` also accepts a `timedelta` |
| `go-sdk` | `RateLimit(ctx, key string, opts RateLimitOptions) (RateLimitResult, error)`, with `Period time.Duration`; result fields as `time.Duration` for `RetryAfter`/`ResetAfter` |
| Docs | New feature page `docs/content/features/rate-limiting.mdx`; API page `docs/content/api/` (or `commands/ratelimit.mdx`) in every language tab; the three how-to recipes rewritten to use `rateLimit`; the cache-guide FAQ ("Does SSDiskDB provide rate limiting? No.") corrected; CHANGELOGs |

Python and Go are released from their own packages (`ssdiskdb` on PyPI,
`github.com/manojgowdain/ssdiskdb-go`), so each needs a minor release (0.2.0).
They need a server with this operation; against an older server the call fails
with the server's "Unknown operation" error (HTTP 400), which the clients
surface as an `OperationError`.

## Dashboard

**Keys page:** "rate limit" is a new type in the type filter and badge
(`KEY_TYPES` and labels in `sdk/dashboard/ui/src/keys.ts`). The value column
reads the stored settings and `tat`:

```
rate limit  my-app  api:asha   87 of 100 left · full in 8 s     in 8 s   [View] [Delete]
rate limit  my-app  api:lin    0 of 100 left · next in 0.6 s    in 60 s  [View] [Delete]
```

"Next in" is shown when `remaining` is 0. View shows the raw record. Delete
resets the limit. No edit.

**Overview page:** a "Rate limits" panel, shown once there has been at least one
check since the server started:

```
Rate limits          1,240 checks/min · 3.1% refused
Most refused:  api:lin 210 · api:bot-7 95 · login:10.0.0.5 12
```

Totals (checks, refused) are in `stats()`, process-wide like the other Overview
counters. The "Most refused" list contains key names, so it is **not** in `stats()`,
which remote API keys can call: it is served only to the dashboard (a dashboard
HTTP route for signed-in accounts, e.g. `GET /api/ratelimits`) and to local
clients. *(My call: keeps one server ID from reading another's key names.)* All of it
lives in memory and resets when the server restarts. Per-key refusal counts are kept
for at most 100 keys (least-recently-refused dropped first), so memory stays
bounded. Keys are shown with their namespace when it is not the local one. The
panel can be hidden in "Edit layout" like the others.

## Testing

- Core: allowed/refused sequence for limit/period/burst; `retryAfter` exact to
  the ms with a mocked clock; `cost` 0 and `cost > burst`; settings change;
  record expires and the key disappears; concurrency (many parallel calls never
  allow more than `burst`); remote namespace isolation; type filters; backup and
  export round-trip.
- Transports: the same check over HTTP, gRPC and `db call`.
- Python and Go: unit tests plus their integration tests against a server.
- Dashboard: Keys row rendering, the Overview panel (vitest, existing patterns).
- `test/` e2e suite: add `rate_limit` to the shared suites.

## Left to the builder

- Exact wording of dashboard strings and doc pages.
- Whether the Overview panel's "checks/min" is a moving minute or since start
  (match the existing Overview counters).
- File layout inside the core (method next to `incr`, or a small module).
