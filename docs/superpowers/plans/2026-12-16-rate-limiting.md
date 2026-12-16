# Rate Limiting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A built-in `rateLimit` operation (GCRA token bucket) in the core, every transport, the Python and Go clients, and the dashboard.

**Architecture:** `DatabaseCore.rateLimit` runs GCRA under the per-key lock and stores one record per key under a new `rl:` data prefix, with a TTL equal to the time until the bucket is full again. Adding it to the operations catalog exposes it over HTTP `/v1`, gRPC `Call` and `ssdiskdb db call`. Totals go into `stats()`. Per-key refusal counts are local-only and reach the dashboard through a signed-in route.

**Tech Stack:** TypeScript (sdk/, node:test), React + vitest (sdk/dashboard/ui), Python 3.9+ (python-sdk/, pytest), Go 1.21+ (go-sdk/).

**Spec:** `docs/superpowers/specs/2026-12-16-rate-limiting-design.md`

## Global Constraints

- Operation name `rateLimit` (catalog, HTTP `/v1/rateLimit`, gRPC `Call`, `db call rateLimit`); category "Rate limiting"; `readOnly: false`.
- Options `{ limit, period, burst?, cost? }`: `limit`, `period` integers ≥ 1; `burst` integer ≥ 1, default `limit`; `cost` integer ≥ 0, default 1. Invalid → `RangeError` (HTTP 400, gRPC `INVALID_ARGUMENT`).
- Result `{ allowed, limit, remaining, retryAfter, resetAfter }`, all numbers integers, times in ms.
- Storage key prefix `rl`; value `{ tat, limit, period, burst }`; record TTL = `resetAfter`.
- Type name `"ratelimit"` (`type()`, `scanKeys`, `getAllKeysPage`, export lines); dashboard label "rate limit".
- A refused call writes nothing (not even new settings). `cost: 0` never writes. `cost > burst` → `allowed: false, retryAfter: -1`, nothing written.
- Read-only mode and maintenance: `rateLimit` rejects with `ReadOnlyError` like other writes (no special case).
- Per-key refusal counts: at most 100 keys, least-recently-refused evicted; never in `stats()`.
- Python `rate_limit(key, *, limit, period_ms, burst=None, cost=1)`; Go `RateLimit(ctx, key, RateLimitOptions)`; both clients release as 0.2.0.
- An older server answers "Unknown operation" with HTTP 400.

## Review Focus

- Burst lowered below the bucket's current fill (settings change while `tat` is far ahead): `remaining` must be clamped to 0, never negative. Test in Task 1.
- A record whose TTL has passed must read as a full bucket and the key must disappear from `keys()`. Test in Task 1.
- 50 concurrent calls with `limit: 10` must allow exactly 10, locally and over gRPC. Tests in Tasks 1 and 2.
- Keys containing `:` and keys in a remote namespace must show their logical name and namespace on the dashboard. Test in Task 4.
- A remote API key calling `stats()` must not see any key names. Test in Task 3.

---

### Task 1: Core operation and the `ratelimit` key type

**Files:**
- Modify: `sdk/core/keys.ts` (`DATA_PREFIXES` add `"rl"`; `KIND_TYPE_NAMES` add `rl: "ratelimit"`)
- Modify: `sdk/core/index.ts` (types; `SSDiskDBClient.rateLimit`; `DatabaseCore.rateLimit` next to `incr` ~line 1999; `getAllKeysPage` type map ~line 3174 add `rl: "ratelimit"`; exports)
- Test: `sdk/tests/rate-limit.test.js` (new)

**Interfaces:**
- Produces: `export interface RateLimitOptions { limit: number; period: number; burst?: number; cost?: number }`, `export interface RateLimitResult { allowed: boolean; limit: number; remaining: number; retryAfter: number; resetAfter: number }`, `SSDiskDBClient.rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult>`. Stored payload `{ tat: number; limit: number; period: number; burst: number }` at `getFullKey("rl", key)`.

- [ ] **Step 1: Write the failing tests** in `sdk/tests/rate-limit.test.js` with `openDb` from `./helpers.cjs` and `t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 })`:
  - `"allows the burst, then refuses with an exact retryAfter"`: `limit: 3, period: 3000`. Calls 1 to 3 → `allowed: true`, `remaining` 2, 1, 0, `resetAfter` 1000, 2000, 3000, `retryAfter` 0. Call 4 → `{ allowed: false, limit: 3, remaining: 0, retryAfter: 1000, resetAfter: 3000 }`. After `t.mock.timers.tick(1000)` call 5 → `allowed: true, remaining: 0`.
  - `"a refused call writes nothing"`: after call 4 above, `db.ttl(key)` and the stored `tat` are unchanged (read with `getAllKeysPage({ type: "ratelimit" })`).
  - `"cost 0 peeks without writing"`: on an empty key → `{ allowed: true, remaining: 3, resetAfter: 0 }` and `await db.exists(key) === false`.
  - `"cost above burst can never succeed"`: `cost: 4, limit: 3` → `{ allowed: false, retryAfter: -1 }`, `exists` false.
  - `"burst defaults to limit and can be raised"`: `limit: 1, period: 1000, burst: 5` → five calls allowed, sixth refused with `retryAfter: 1000`.
  - `"lowering burst clamps remaining at 0"`: fill with `burst: 10`, then call with `burst: 2` → `remaining === 0`, never negative.
  - `"the record expires when the bucket is full again"`: one call, `tick(1001)`, then `await db.keys("*")` has no `key`, and the next call returns `remaining: 2`.
  - `"invalid options are a RangeError"`: `limit: 0`, `period: 1.5`, `burst: 0`, `cost: -1`, `limit: Infinity`.
  - `"is its own key type"`: `type(key) === "ratelimit"`, `scanKeys({ type: "ratelimit" })` and `getAllKeysPage({ type: "ratelimit" })` list it, `del(key) === 1` resets it.
  - `"concurrent calls never exceed the limit"`: 50 × `Promise.all` of `rateLimit(key, { limit: 10, period: 60000 })` → exactly 10 `allowed`.
  - `"survives export and import"`: `exportData` then `importData` into a fresh db keeps `type(key) === "ratelimit"`.
  - `"read-only mode rejects it"`: `setReadOnly(true)` → rejects with `ReadOnlyError`.

- [ ] **Step 2: Run** `node --test sdk/tests/rate-limit.test.js` (from `sdk/`, after `npm run build`). Expected: FAIL, `db.rateLimit is not a function`.

- [ ] **Step 3: Implement** `DatabaseCore.rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult>`: validate, then `withKeyLock(fullKey, …)` read live record, GCRA as in the spec ("Algorithm (GCRA)"), clamp `remaining` to `[0, burst]`, write only when allowed and `cost > 0`, with `writeRecord(fullKey, encodePayload({ tat, limit, period, burst }), now + resetAfter)`. Add the `rl` entries in `keys.ts` and the `getAllKeysPage` map. Export the two types from the package root and `mod.ts`.

- [ ] **Step 4: Run** `npm run build && node --test tests/rate-limit.test.js`. Expected: PASS. Then `npm test`. Expected: all pass (existing type lists may need `ratelimit` added where tests enumerate types).

- [ ] **Step 5: Commit** `git commit -m "Core: rateLimit (GCRA) and the ratelimit key type"`.

### Task 2: Every transport

**Files:**
- Modify: `sdk/core/operation-catalog.ts` (entry after `cas`: `{ name: "rateLimit", category: "Rate limiting", readOnly: false, exampleArgs: ["api:user:1", { limit: 100, period: 60000 }] }`)
- Modify: `sdk/core/operation-docs.ts` (`rateLimit: doc("key, options", "Counts a request against a token-bucket limit and says whether it is allowed. options: { limit, period (ms), burst?, cost? }.", "{ allowed, limit, remaining, retryAfter, resetAfter }; times in ms.")`)
- Modify: `sdk/core/namespace.ts` (`rateLimit: (key, options) => client.rateLimit(scopeKey(key), options)`)
- Modify: `sdk/core/index.ts` (`RemoteSSDiskDBClient.rateLimit` via `this.request("rateLimit", [key, options])`; `"rateLimit"` in `FORWARDED_METHODS`)
- Modify: `sdk/core/grpc/client.ts` (`async rateLimit(...args: any[]) { return this.invoke("rateLimit", args); }`)
- Test: `sdk/tests/rate-limit.test.js` (extend); `sdk/tests/cli.test.js` (the `db call` test, which uses that file's `runCli`)

**Interfaces:**
- Consumes: `rateLimit` from Task 1.
- Produces: `POST /v1/rateLimit` with body `["key", { "limit": 3, "period": 3000 }]` → `{ "result": RateLimitResult }`.

- [ ] **Step 1: Write the failing tests:**
  - `"works over gRPC, HTTP and the SSDiskDB class"`: same 4-call sequence as Task 1 through `connect("ssdiskdb+grpc://…")`, `connect("ssdiskdb://…")` and `new SSDiskDB(path)`; call 4 `allowed: false`.
  - `"namespaces are separate"`: `ns-a` and `ns-b` with the same key each get a full bucket; the local client sees two `rl:client:…` keys.
  - `"concurrent gRPC calls never exceed the limit"`: 50 parallel over one gRPC client, `limit: 10` → 10 allowed.
  - `"bad options over HTTP are a 400"`: `POST /v1/rateLimit` with `limit: 0` → status 400.
  - in `cli.test.js`, `"db call rateLimit"`: `runCli(["db","call","rateLimit",'["k",{"limit":1,"period":1000}]',"--path",p])` exits 0 and prints `"allowed": true` (or `allowed: true`).
- [ ] **Step 2: Run** the file. Expected: FAIL (`Unknown operation: rateLimit` or missing method).
- [ ] **Step 3: Implement** the five file changes above.
- [ ] **Step 4: Run** `npm run build && npm test`. Expected: all pass; `GET /v1` lists `rateLimit`.
- [ ] **Step 5: Commit** `git commit -m "rateLimit over HTTP, gRPC, the CLI and remote clients"`.

### Task 3: Activity counters and the dashboard route

**Files:**
- Modify: `sdk/core/metrics.ts` (`StatsSnapshot.rateLimits: { checks: number; refused: number }`; class `RateLimitActivity` with `record(key: string, allowed: boolean): void` and `top(n: number): Array<{ key: string; refused: number }>`, max 100 keys, evict least-recently-refused)
- Modify: `sdk/core/index.ts` (`DatabaseCore.rateLimit` records each call; local-only `rateLimitActivity(top = 10): { checks: number; refused: number; topRefused: Array<{ namespace: string; key: string; refused: number }> }` on `DatabaseCore` and `LocalDatabaseAdmin`, not in the catalog)
- Modify: `sdk/dashboard/server.ts` (`GET /api/ratelimits` for any signed-in account → `rateLimitActivity()`; 404 `{ error }` for remote-mode sessions)
- Test: `sdk/tests/rate-limit.test.js`, `sdk/tests/http-api.test.js` (or a new `dashboard-ratelimits.test.js` following `dashboard-keys.test.js`)

**Interfaces:**
- Consumes: Task 1, Task 2.
- Produces: `GET /api/ratelimits` → `{ checks, refused, topRefused: [{ namespace, key, refused }] }`; `stats().rateLimits`.

- [ ] **Step 1: Write the failing tests:**
  - `"stats counts checks and refusals"`: 4 calls as in Task 1 → `stats().rateLimits` deep-equals `{ checks: 4, refused: 1 }`.
  - `"rateLimitActivity lists the most refused keys with their namespace"`: refusals on `a` ×3 locally and `b` ×1 in namespace `ns-a` → `topRefused` `[{ namespace: "Local", key: "a", refused: 3 }, { namespace: "ns-a", key: "b", refused: 1 }]`.
  - `"keeps at most 100 keys"`: refusals on 150 keys → `top(1000).length === 100`.
  - `"remote stats never show key names"`: over gRPC as `ns-a`, `JSON.stringify(await remote.stats())` does not contain the refused key name.
  - `"GET /api/ratelimits needs sign-in"`: 401 without a session, 200 with the activity shape when signed in.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the three file changes above.
- [ ] **Step 4: Run** `npm run build && npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Rate-limit activity: stats totals and a dashboard route"`.

### Task 4: Dashboard UI

**Files:**
- Modify: `sdk/dashboard/ui/src/keys.ts` (`KEY_TYPES` add `"ratelimit"`; `TYPE_LABELS.ratelimit = "rate limit"`; `export function rateLimitSummary(value: { tat: number; limit: number; period: number; burst: number }, now: number): string`)
- Modify: `sdk/dashboard/ui/src/pages/Keys.tsx` (value cell uses `rateLimitSummary` for that type; not editable)
- Modify: `sdk/dashboard/ui/src/api.ts` (`rateLimits(): Promise<RateLimitActivity>`), `src/preferences.tsx` (`WIDGETS` add `"ratelimits"`), `src/pages/overview/widgets.tsx` (panel "Rate limits", hidden while `checks === 0`)
- Modify: `sdk/dashboard/ui-assets.generated.ts` (via `npm run build:dashboard`)
- Test: `sdk/dashboard/ui/src/keys.test.ts`, `src/pages/Keys.test.tsx`, `src/pages/Overview.test.tsx`

**Interfaces:**
- Consumes: `GET /api/ratelimits` (Task 3); key entries of type `"ratelimit"` from `GET /api/keys` (Task 1).

- [ ] **Step 1: Write the failing tests:**
  - `keys.test.ts` `"summarises a rate limit"`: `rateLimitSummary({ tat: now + 2000, limit: 100, period: 60000, burst: 100 }, now)` → `"97 of 100 left · full in 2 s"`; with `tat: now + 60000` → `"0 of 100 left · next in 0.6 s"`.
  - `Keys.test.tsx` `"shows rate limits with their namespace and logical name"`: an entry `{ key: "rl:client:my-app:api:asha", type: "ratelimit", … }` renders namespace `my-app`, key `api:asha`, badge "rate limit", no Edit button.
  - `Overview.test.tsx` `"shows the rate-limit panel once there are checks"`: `/api/ratelimits` `{ checks: 1240, refused: 38, topRefused: [{ namespace: "Local", key: "api:lin", refused: 210 }] }` → panel "Rate limits" containing `3.1% refused` and `api:lin 210`; with `checks: 0` no panel.
- [ ] **Step 2: Run** `cd sdk/dashboard/ui && npx vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement** the UI changes above.
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck`, then from `sdk/`: `npm run build:dashboard && node scripts/embed-dashboard-ui.cjs --check && npm test`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Dashboard: rate limits on Keys and Overview"`.

### Task 5: Python client 0.2.0

**Files:**
- Modify: `python-sdk/src/ssdiskdb/results.py` (`class RateLimitResult(NamedTuple): allowed: bool; limit: int; remaining: int; retry_after: int; reset_after: int`)
- Modify: `python-sdk/src/ssdiskdb/client.py` (`def rate_limit(self, key: str, *, limit: int, period_ms: Milliseconds, burst: Optional[int] = None, cost: int = 1) -> RateLimitResult` via `self._write("rateLimit", key, {...})`; `period_ms` accepts `timedelta` like `ttl_ms`)
- Modify: `python-sdk/src/ssdiskdb/async_client.py` (`rate_limit = _async(SSDiskDB.rate_limit)`), `__init__.py` (`__all__` add `"RateLimitResult"`; `__version__ = "0.2.0"`, which hatch reads), `CHANGELOG.md`, `README.md` (Operations block example)
- Test: `python-sdk/tests/test_unit.py`, `python-sdk/tests/test_integration.py`

- [ ] **Step 1: Write the failing tests:** unit `test_rate_limit_sends_options` (fake transport records body `["api:1", {"limit": 3, "period": 3000}]`; `burst` omitted when `None`; `timedelta(seconds=3)` → `3000`); integration `test_rate_limit(db)`: four calls with `limit=3, period_ms=3000` → fourth `allowed is False`, `retry_after` between 1 and 1000.
- [ ] **Step 2: Run** `pytest -q` (integration with `SSDISKDB_CLI` pointing at the built `sdk/dist/cjs/cli/index.js`). Expected: FAIL.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** `pytest -q`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Python client 0.2.0: rate_limit"`.

### Task 6: Go client v0.2.0

**Files:**
- Modify: `go-sdk/types.go` (`type RateLimitOptions struct { Limit int; Period time.Duration; Burst int; Cost *int }` — `Burst` 0 means default, `Cost` nil means 1; `type RateLimitResult struct { Allowed bool; Limit, Remaining int; RetryAfter, ResetAfter time.Duration }`, `RetryAfter` −1 ns when the call can never succeed)
- Modify: `go-sdk/commands.go` (`func (c *Client) RateLimit(ctx context.Context, key string, opts RateLimitOptions) (RateLimitResult, error)`, via `queryObject(ctx, c, "rateLimit", key, options)` with `period` in ms)
- Modify: `go-sdk/CHANGELOG.md`, `go-sdk/README.md`; `client.go` `Version = "0.2.0"`
- Test: `go-sdk/client_test.go`, `go-sdk/integration_test.go`

- [ ] **Step 1: Write the failing tests:** `TestRateLimitArguments` (request body `["api:1",{"limit":3,"period":3000}]`; `Cost: &zero` sends `"cost":0`); integration `TestIntegrationRateLimit`: 4th call `Allowed == false`, `RetryAfter` in `(0, time.Second]`.
- [ ] **Step 2: Run** `go test ./...` (and with `SSDISKDB_TEST_URL`). Expected: FAIL to compile.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** `gofmt -l . && go vet ./... && go test -race ./...`. Expected: PASS, no gofmt output.
- [ ] **Step 5: Commit** `git commit -m "Go client v0.2.0: RateLimit"`.

### Task 7: Docs and the e2e suite

**Files:**
- Create: `docs/content/features/rate-limiting.mdx` (what it is, GCRA in plain words, options and result, Node/Python/Go/HTTP/CLI tabs, read-only behaviour: decide to let traffic through or block it, dashboard)
- Create: `docs/content/commands/ratelimit.mdx` (same layout as `commands/setnx.mdx`)
- Modify: `docs/content/how-to/rate-limit-requests-{nodejs,python,go}.mdx` (use `rateLimit`; show `Retry-After`; keep the fixed-window recipe as a variation)
- Modify: `docs/content/guides/how-to-use-ssdiskdb-as-cache.mdx` FAQ "Does SSDiskDB provide rate limiting?" → yes, link to the feature page
- Modify: `sdk/CHANGELOG.md` (0.5.1 Added), `sdk/README.md` (method table)
- Modify: `test/shared/suite.mjs`, `test/python/run.py`, `test/go/run/main.go` (a `rate_limit` feature each)
- Test: `cd docs && npm run typecheck && npm run build`

- [ ] **Step 1: Write** the pages and edits above.
- [ ] **Step 2: Run** `cd docs && npm run typecheck && npm run build`. Expected: build succeeds; `check-site.mjs` reports no broken links.
- [ ] **Step 3: Run** the e2e suites against a server built from this branch (`node sdk/dist/cjs/cli/index.js start --path <tmp>`), as in `test/results/REPORT.md` "How to re-run". Expected: `rate_limit` PASS in every language.
- [ ] **Step 4: Commit** `git commit -m "Docs and e2e: rate limiting"`.
