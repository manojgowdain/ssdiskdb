# Per-key request limits (step 13.4)

An admin can cap how many requests one API key makes. The plan asks for the
engine's GCRA (the algorithm behind the `rateLimit` operation).

## Rule

A `rate` field in the key's scopes JSON (13.2, `servers.scopes`):

```json
{"rate": {"limit": 100, "period": 1000, "burst": 200}}
```

At most `limit` requests per `period` milliseconds, with bursts up to
`burst` (default `limit`). `limit` and `burst` 1 to 10⁹, `period` 1 ms to
24 h. A key with a rate is no longer "full access" even with every
permission. Unknown fields inside `rate` are refused.

## The algorithm, without a write per request

`rateLimit` keeps its state in a storage record and writes it on every
allowed call: right for an application's own limits, too costly for every
request of every key. The GCRA arithmetic moved into a pure function,
`ssdb_core::rate_limit::gcra_step(stored_tat, now, limit, period, burst,
cost)`; `rateLimit` uses it unchanged (its conformance cases still pass), and
the auth store keeps one arrival time per limited server ID in memory
(`AuthStore::limits`, a `HashMap` pruned of full limits past 100 000 IDs). A
restart starts every limit afresh; for one server that is the honest
trade-off, and a cluster (Phase 15) will need a shared or per-node budget.

## What counts

`AuthStore::authorize` counts one request and sets `Caller::throttled` (the
milliseconds to wait) when it is over; `authenticate` does not count.

- HTTP `/api/rpc`, REST `/v1/*` (operations, `kv`, publish, request,
  subscribe), gRPC calls (including the gRPC Handshake and streams, once):
  one each. A batch or `atomic` is one request.
- Redis: every command, `AUTH` included (the connection re-checks its key at
  each command, which is where it counts).
- Not counted: the HTTP handshake and heartbeat.

Refusals: `CoreError::Limited(ms)`, name `RateLimitError`, message `the
request limit of this API key is reached: retry in <ms> ms`: HTTP 429, gRPC
`RESOURCE_EXHAUSTED`, Redis `-ERR …`. Checked in the gRPC `authorize`, after
REST authentication, at the start of `rpc::call` (HTTP RPC) and at the RESP
command gate, before anything runs.

## Managing

Dashboard: the Access dialog has "Request limit … per second / minute /
hour", and the Access column shows it. CLI: `ssdiskdb server scopes <id>
--rate 100/1s [--burst n]` (each call sets the whole rule). No proto change:
it travels in `scopes_json`.

## Tests

`access::tests` (parse and store rate), `auth::tests::request_limits_count_each_authorized_request`
(third request over a 2/min limit, handshake not counted, removal at once),
`rpc::tests` (throttled caller refused), the existing `rateLimit` tests and
conformance cases (the refactor), `Servers.test.tsx` (dialog), CLI
`TestServerScopes` and `cli/test-accounts.sh` (429 against a real engine),
and `playwright/tests/api/scopes.spec.ts` (HTTP 429 and the Redis error).
