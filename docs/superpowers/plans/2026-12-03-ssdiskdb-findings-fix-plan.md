# SSDiskDB Findings Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix every defect found in the 2026-12-03 feature sweep, security first, so each surface (library, remote HTTP, gRPC, RESP, CLI, dashboard) behaves as documented.

**Architecture:** Fixes stay inside the existing modules. Remote identity becomes a resolved `ServerRecord` that fixes the namespace, so callers no longer choose it. Shared validation lives next to the code it guards. Transports call a non-transactional view of the core. Storage-format changes (Task 15) get a one-time migration in the same open path as the legacy-config import.

**Tech Stack:** TypeScript (ESM + CJS builds), Node 20, `level` 10, `better-sqlite3` ~12.4.1, `@grpc/grpc-js`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-ssdiskdb-test-report.md` (finding IDs S1–S6, D1–D10, R1, G1, C1, H1, U1 refer to it)

## Global Constraints

- Node 20.19 must keep working: `better-sqlite3` stays `~12.4.1` (12.5+ has no Node 20 prebuilds).
- Imports use `.ts` extensions; `Buffer` is imported from `node:buffer` in every file that uses it (Deno check needs it).
- Tests: `node:test` files in `tests/*.test.js`, using `openDb(t, options)`, `tempDir(prefix)`, `connect` from `tests/helpers.cjs`, run against `dist/cjs` after `npm run build`.
- Run one file: `npm run build && node --test --test-force-exit tests/<file>.test.js`. Full gate before each commit: `npm test` (74+ tests, 0 fail) and `npm run typecheck`.
- Errors that mean "bad input" are `TypeError`/`RangeError` (HTTP RPC maps them to 400) with Redis-style messages where one exists (`ERR value is not an integer or out of range`).
- No new runtime dependencies.
- Commit only after the step's tests pass; one commit per task.

## Review Focus

1. **Existing deployments after S1**: a client registered by IP that also sends an unregistered `X-Server-Id` is now refused (403). Task 1 adds a test, and the upgrade note must say so.
2. **Existing data after S4/D1 migrations**: reopening a 0.3.x folder must keep every key readable. Tasks 2 and 15 each include a "legacy folder reopens with the same values" test.
3. **Second process while the server runs**: the CLI forwarding path (`src/core/control.ts`) must keep working after Task 7 changes which client the transports call. Task 7 runs `tests/multi-session.test.js`.
4. **Passwords created before Task 6** (64-hex SHA-256) must still log in and are upgraded on success. Task 6 tests this.
5. **Junior/senior UI after Task 4**: buttons must still work after the switch from inline `onclick` to delegated listeners. Task 4 includes a DOM-level test of the rendered row.

---

### Task 1: Bind remote identity to its namespace (S1)

**Files:**
- Modify: `src/core/auth.ts`, `src/dashboard.ts` (`/api/handshake`, `/api/heartbeat`, `/api/rpc`), `src/grpc/server.ts:70-95`, `src/core/config-store.ts` (`upsertServer`)
- Test: `tests/remote-identity.test.js` (new)

**Interfaces:**
- Produces: `authenticateRemote(client: unknown, ip: string, serverId: string | undefined, apiKey: string | undefined): ServerRecord | undefined` in `src/core/auth.ts`. It returns the matched record. If the key matched by IP and `serverId` is set to a different value, it returns `undefined`. `validateApiKey` stays as `Boolean(authenticateRemote(...))`.
- Produces: the namespace for every remote call is `scopedClient(database, record.address)`. No remote call reaches the unscoped client. `upsertServer` throws `TypeError("'Local' is a reserved server ID")` for `local` in any case.

- [ ] **Step 1: Write the failing tests**

```js
test("an IP-registered key cannot pick another namespace or the root", async (t) => {
  // server with dashboard; root key root:secret = "only-local"; tenant "probe-http" wrote tenant-secret
  // config.upsertServer("127.0.0.1", { apiKey: "ip-key-123" })
  assert.equal((await rpc({ "X-API-Key": "ip-key-123", "X-Server-Id": "Local" }, "get", ["root:secret"])).status, 403);
  assert.equal((await rpc({ "X-API-Key": "ip-key-123", "X-Server-Id": "probe-http" }, "get", ["tenant-secret"])).status, 403);
  const own = await rpc({ "X-API-Key": "ip-key-123" }, "set", ["k", 1]);
  assert.equal(own.status, 200);
  assert.equal(await db.get("client:127.0.0.1:k"), 1);
  await rpc({ "X-API-Key": "ip-key-123" }, "flush", []);
  assert.equal(await db.get("root:secret"), "only-local");
});
test("gRPC applies the same identity binding", async (t) => {
  // connect(`ssdiskdb+grpc://ip-key-123@${address}/Local`) rejects /UNAUTHENTICATED|PERMISSION_DENIED/
});
test("'Local' cannot be registered", (t) => { assert.throws(() => db.config.upsertServer("local", { apiKey: "x".repeat(12) }), /reserved/); });
```

- [ ] **Step 2: Run to verify they fail** — `npm run build && node --test --test-force-exit tests/remote-identity.test.js`. Expected: first test FAILs with `200 !== 403`.
- [ ] **Step 3: Implement `authenticateRemote`** and switch the three dashboard routes and the gRPC auth interceptor to it. The rpc client becomes `scopedClient(client, record.address)`. Return 403 `"Forbidden: Client server not allowed"` when it returns `undefined`.
- [ ] **Step 4: Run the new file, then `tests/auth.test.js tests/grpc.test.js test.js`.** Expected: PASS (update `test.js` "VPC Cross-Server" only if it relied on header-chosen namespaces).
- [ ] **Step 5: Add the upgrade note to `readme.md` "Migration and compatibility"** (IP-registered clients are namespaced by their IP; `Local` is no longer reachable remotely), then commit `fix(security): bind remote API keys to their registered namespace`.

### Task 2: Unambiguous namespaces and server-ID validation (S4)

**Files:**
- Modify: `src/core/namespace.ts:10`, `src/core/keys.ts:39-45`, `src/core/config-store.ts` (`upsertServer`), `src/index.ts` (open path next to `importLegacyLevelConfig`)
- Test: `tests/remote-identity.test.js`

**Interfaces:**
- Consumes: Task 1 `authenticateRemote`.
- Produces: `serverNamespacePrefix(serverId: string): string` → `` `client:${serverId.replace(/%/g, "%25").replace(/:/g, "%3A")}:` `` in `src/core/namespace.ts`, used by `scopedClient` and `clientDataKey`.
- Produces: `validateServerAddress(address: string): string` in `src/core/config-store.ts`. It accepts `/^[A-Za-z0-9._-]{1,128}$/` or any `net.isIP(address) !== 0` and throws `TypeError` otherwise. `upsertServer`, CLI `server add` and `POST /api/servers` call it.
- Produces: `async function migrateNamespacePrefixes(db, config)` runs once (meta key `namespace_prefix_v2`). It renames `*client:<raw>:` keys to the encoded prefix for registered addresses that contain `:` or `%`, longest address first.

- [ ] **Step 1: Failing tests:** tenant `ten` writes `b:secret`; tenant `ten:b` → `upsertServer` throws `TypeError` (not an IP). Tenant `::1` (IPv6) keeps its data after reopen. `validateServerAddress('x"><img>')` throws.
- [ ] **Step 2: Run** → FAIL (`ten:b` registers).
- [ ] **Step 3: Implement** the three functions above; replace every `` `client:${…}:` `` literal with `serverNamespacePrefix`.
- [ ] **Step 4: Run** the file plus `tests/grpc.test.js test.js` → PASS, including a legacy-folder test that writes `s:client:::1:k` with `level` directly, reopens, and reads `k` through the `::1` namespace.
- [ ] **Step 5: Commit** `fix(security): encode server IDs in namespace prefixes and validate addresses`.

### Task 3: Block prototype keys in JSON paths (S2)

**Files:**
- Create: `src/core/json-path.ts`
- Modify: `src/index.ts` (`jsonPathGet`, `jsonset`, `jsondel`)
- Test: `tests/json-path.test.js` (new)

**Interfaces:**
- Produces: `parseJsonPath(path: string): string[]`. It strips `$`/`$.` and splits on `.`. It throws `TypeError("Invalid JSON path segment: <seg>")` for `__proto__`, `constructor`, `prototype` or an empty segment. Reads and writes walk only own properties (`Object.hasOwn`), and new intermediate objects are plain `{}`.

- [ ] **Step 1: Failing test**

```js
for (const path of ["$.__proto__.polluted", "$.a.constructor.prototype.polluted", "$..x"]) {
  await assert.rejects(db.jsonset("doc", "yes", path), TypeError);
}
assert.equal(({}).polluted, undefined);
await db.jsonset("doc", { a: {} }); assert.equal(await db.jsonget("doc", "$.a.toString"), undefined);
// same payload over remote HTTP RPC → status 400
```

- [ ] **Step 2: Run** → FAIL (`jsonset` resolves; `({}).polluted === "yes"`).
- [ ] **Step 3: Implement** `parseJsonPath` and use it in the three methods.
- [ ] **Step 4: Run** the file plus `tests/advanced-types*.test.js` (whichever covers JSON) → PASS.
- [ ] **Step 5: Commit** `fix(security): reject prototype keys in JSON paths`.

### Task 4: Remove inline-handler injection from the dashboard (S3)

**Files:**
- Modify: `src/dashboard.ts` (server rows ~1360-1390, sub-account rows ~1862-1875, `copyToClipboard`/`copyConnectionUrl`/`toggleBlockServer`/`reissueServerKey`/`deleteAllowedServer`/`deleteSubaccount` callers), `src/core/config-store.ts` (`validateAccountUsername`)
- Test: `tests/dashboard-xss.test.js` (new)

**Interfaces:**
- Produces: rows render `data-address="${escapeHtml(address)}"`, `data-api-key="${escapeHtml(apiKey)}"`, `data-username="${escapeHtml(username)}"` and `data-action="block|reissue|remove|copy-key|copy-uri|delete-subaccount"`. One delegated `click` listener per table reads `event.target.closest('[data-action]').dataset`. No template literal is placed inside an `on*` attribute anywhere in the file.
- Produces: `validateAccountUsername` also requires `/^[A-Za-z0-9._@-]{1,64}$/`. Legacy names still render escaped.

- [ ] **Step 1: Failing tests:**
  - `assert.doesNotMatch(dashboardHtml, /on\w+="[^"]*\$\{/)` on the served HTML for an admin session.
  - Creating a sub-account named `q"><img>` via `POST /api/subaccounts` returns 400.
  - A senior `POST /api/servers` with address `x"><img src=x>` returns 400 (via Task 2 validation).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the data-attribute rendering and the delegated listeners. Keep the existing `confirm`/`prompt` flows.
- [ ] **Step 4: Run** the file plus `tests/auth.test.js test.js` → PASS. Then check by hand in a browser that Block, Reissue, Remove, Copy Key, Copy URI and sub-account Delete still work as admin, and that junior sees "No actions allowed".
- [ ] **Step 5: Commit** `fix(security): stop interpolating server and account names into inline handlers`.

### Task 5: CSRF protection for cookie-authenticated APIs (S5)

**Files:**
- Modify: `src/dashboard.ts` (auth gate, before route dispatch)
- Test: `tests/dashboard-csrf.test.js` (new)

**Interfaces:**
- Produces: `isTrustedBrowserRequest(req: IncomingMessage): boolean`. It returns true for safe methods. For POST/PUT/PATCH/DELETE under `/api/` it requires `content-type` to start with `application/json` and, when `Origin` is present, `new URL(origin).host === req.headers.host`. API-key routes (`/api/rpc`, `/api/handshake`, `/api/heartbeat`) are exempt. `/api/logout` and `/api/flush` send `Content-Type: application/json` from the dashboard script.

- [ ] **Step 1: Failing tests:** a `text/plain` POST to `/api/operations` with a valid cookie → 403. A JSON POST with `Origin: http://evil.example` → 403. A JSON POST with matching Origin → 200. A JSON POST with no Origin (CLI/fetch from Node) → 200.
- [ ] **Step 2: Run** → FAIL (200).
- [ ] **Step 3: Implement** the check, returning 403 `Forbidden: cross-site request`. Make the dashboard's own `fetch` calls send JSON content type on every POST.
- [ ] **Step 4: Run** the file plus `tests/first-run-setup.test.js tests/multi-session.test.js tests/auth.test.js test.js` → PASS.
- [ ] **Step 5: Commit** `fix(security): reject cross-site and non-JSON state-changing dashboard requests`.

### Task 6: Salted password hashes and login throttling (S6)

**Files:**
- Modify: `src/core/config-store.ts` (`hashPassword`, new `verifyPassword`), `src/dashboard.ts` (`authenticateLocal`, Basic auth, `/api/login`, sub-account admin-password checks), `src/cli.ts` (`requireAdmin`), `docs/IMPLEMENTATION_STATUS.md`, `tests/package-metadata.test.js`
- Test: `tests/passwords.test.js` (new)

**Interfaces:**
- Produces: `hashPassword(password: string): string` → `scrypt$16384$8$1$<salt b64>$<hash b64>` (16-byte salt, 32-byte key, `crypto.scryptSync`).
- Produces: `verifyPassword(password: string, stored: string): { ok: boolean; needsRehash: boolean }`. It accepts the scrypt format and legacy 64-hex SHA-256 (`needsRehash: true`) and compares with `timingSafeEqual`.
- Produces: `class LoginThrottle { check(key: string): number /* ms until allowed, 0 = allowed */; fail(key: string): void; succeed(key: string): void }`. Key is `${ip}|${username}`. Limit: 5 failures per 15 minutes → 429 with a `Retry-After` header in seconds.

- [ ] **Step 1: Failing tests:**
  - The stored hash for a new admin matches `/^scrypt\$/`.
  - A legacy SHA-256 admin (written with `config.setAdmin(name, sha256(pw))`) logs in with 200, and afterwards the stored hash starts with `scrypt$`.
  - The 6th wrong password within 15 minutes returns 429 with `Retry-After`.
  - A correct password after 429 is still rejected until the window passes (inject a clock into `LoginThrottle`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**. `setAdmin`/`upsertSubaccount` keep taking a hash, and callers pass `hashPassword(pw)`. The existing first-run tests that read `getCredentials().passwordHash` compare via `verifyPassword`.
- [ ] **Step 4: Update** `docs/IMPLEMENTATION_STATUS.md` (drop "unsalted SHA-256" and "no login throttling"). Change `tests/package-metadata.test.js` to key off the remaining gaps, CSRF and audit log, until those are fixed. Run `npm test` → PASS.
- [ ] **Step 5: Commit** `fix(security): scrypt password hashes with legacy upgrade and login throttling`.

### Task 7: Per-caller transactions (D8)

**Files:**
- Modify: `src/index.ts` (`multi`/`exec`/`discard`/`watch`, write methods), `src/dashboard.ts` (`/api/rpc`, `/api/operations`), `src/grpc/server.ts`, `src/resp/server.ts`, `src/core/control.ts`
- Test: `tests/transactions.test.js` (new)

**Interfaces:**
- Produces: `DatabaseCore.direct(): SSDiskDBClient`, a cached view whose writes never consult `transactionActive`. Every transport and the control server call operations on `database.direct()` (or `scopedClient(database.direct(), id)`).
- Produces: while `transactionActive`, every catalog operation with `readOnly === false` (from `src/core/operation-catalog.ts`) queues and returns `"QUEUED"`.

- [ ] **Step 1: Failing tests:**
  - Inside `multi()`: `assert.equal(await db.incr("c"), "QUEUED")`, `assert.equal(await db.hset("h","f",1), "QUEUED")`, `assert.equal(await db.hget("h","f"), undefined)`, and after `exec()` → `hget` is `1`.
  - With the server process in `multi()`, a remote HTTP client's `set("k","v")` returns `1`, and after the server's `discard()` the remote `get("k")` is `"v"`.
- [ ] **Step 2: Run** → FAIL (`0 !== "QUEUED"`; remote set returns `"QUEUED"`).
- [ ] **Step 3: Implement** the queueing generically, using a single wrapper keyed on the catalog `readOnly` flag instead of per-method `if` blocks, plus `direct()`.
- [ ] **Step 4: Run** the file plus `tests/multi-session.test.js test.js` → PASS.
- [ ] **Step 5: Commit** `fix: queue every write in MULTI and keep transports out of local transactions`.

### Task 8: Key listing and `type()` across all data kinds (D2)

**Files:**
- Modify: `src/index.ts` (`keys`, `dbsize`, `randomkey`, `type`), `src/core/namespace.ts:68-76`
- Test: `tests/keys.test.js` (new)

**Interfaces:**
- Consumes: the kind prefix list already in `src/core/namespace.ts:129` (`["s","h","z","l","st","pf","geo","x","json"]`). Move it to `src/core/keys.ts` as `export const DATA_PREFIXES` and import it in both places.
- Produces: `keys(pattern)` returns unique logical key names across all kinds (a hash name once, not once per field). Root calls hide `client:` names. Scoped calls list only their namespace. `type()` returns `"json"`, `"geo"`, `"stream"` and `"pf"` for the extra kinds.

- [ ] **Step 1: Failing tests:** with one string, a hash with two fields, a list, a json, a stream, a geo set and a pf key, assert `(await db.keys("*")).sort()` equals the 7 names, `dbsize() === 7`, and `type()` returns `["string","hash","list","json","stream","geo","pf"]` in order. Over a remote HTTP client: `keys("kp:*")` after setting `kp:a`, `kp:b` → `["kp:a","kp:b"]`.
- [ ] **Step 2: Run** → FAIL (`dbsize=1`; remote `[]`).
- [ ] **Step 3: Implement** one prefix-iterating generator `listLogicalKeys(prefixFilter: string)` in `src/index.ts`, used by all four methods. Scoped `keys` calls it with the namespace prefix rather than going through root `keys()`.
- [ ] **Step 4: Run** the file plus `test.js tests/grpc.test.js` → PASS. RESP `KEYS`/`DBSIZE` pick this up automatically.
- [ ] **Step 5: Commit** `fix: list, count and type keys of every data kind, including remote namespaces`.

### Task 9: Input validation for counters, scores, geo and bits (D3, D7)

**Files:**
- Modify: `src/index.ts` (`incr`, `incrby`, `decr`, `decrby`, `hincrby`, `zset`, `geoadd`, `setbit`, `getbit`, `bitfield`)
- Test: `tests/validation.test.js` (new)

**Interfaces:**
- Produces: `assertSafeInteger(value: unknown, name: string): number` (throws `TypeError("ERR value is not an integer or out of range")`). Counters throw the same error when the stored value is not an integer, and the stored value is left unchanged. `zset` requires `Number.isFinite(score)`. `geoadd` requires longitude in [-180, 180] and latitude in [-85.05112878, 85.05112878] (`RangeError`). Bit offsets require `0 <= offset < 2 ** 32` and `offset < maxBitOffset`, where `connect` option `limits.maxBitOffset` defaults to `8 * 1024 * 1024 * 8` (8 MB).

- [ ] **Step 1: Failing tests:** `incr` on `{important:true}` rejects and the value is unchanged. `incr("c","5")` and `incrby("c",1.5)` reject. `zset("z","m","abc")` rejects. `geoadd` with latitude 100 rejects. `setbit("b", 2**26, 1)` rejects under the default limit and succeeds with `limits: { maxBitOffset: 2**27 }`. Over HTTP RPC each returns 400.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the checks at method entry, before any lock or write.
- [ ] **Step 4: Run** the file plus `npm test` → PASS (fix any existing test that relied on the lenient behaviour and say so in the commit message).
- [ ] **Step 5: Commit** `fix: validate counters, scores, coordinates and bit offsets`.

### Task 10: Accurate delete counts (D4)

**Files:**
- Modify: `src/index.ts` (`del`, `unlink`), `src/resp/server.ts` (no change expected; covered by test)
- Test: `tests/validation.test.js`

**Interfaces:**
- Produces: `del(key)` and `unlink(key)` resolve to `1` if a live record was removed, otherwise `0`.

- [ ] **Step 1: Failing test:** `assert.equal(await db.del("missing"), 0)`, `assert.equal(await db.unlink("missing"), 0)`, and RESP `DEL present missing` → `1`.
- [ ] **Step 2: Run** → FAIL (`1 !== 0`).
- [ ] **Step 3: Implement** by reading the live record inside the key lock before deleting.
- [ ] **Step 4: Run** → PASS, plus `npm test`.
- [ ] **Step 5: Commit** `fix: del and unlink report 0 for missing keys`.

### Task 11: Redis-compatible stream IDs and XREAD (D5)

**Files:**
- Modify: `src/index.ts` (`xadd`, `xrange`, `xread`)
- Test: `tests/streams.test.js` (new)

**Interfaces:**
- Produces: `parseStreamId(id: string): { ms: number; seq: number }` (throws `TypeError` for malformed IDs). Auto IDs are `max(now, last.ms)-seq`, where seq increments within the same ms. An explicit ID must be greater than the last ID (`TypeError("ERR The ID specified in XADD is equal or smaller than the target stream top item")`). `xread` returns entries strictly after the given ID.

- [ ] **Step 1: Failing tests:** two `xadd` calls in the same millisecond (stub `Date.now`) yield `T-0` then `T-1`. `xadd(k, f, "5-1")` twice rejects the second. `xadd(k, f, "4-0")` after `5-1` rejects. `xread({ k: id1 })` returns only the entry after `id1`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `fix: monotonic stream IDs and exclusive XREAD start`.

### Task 12: PFMERGE keeps the destination (D6)

**Files:**
- Modify: `src/index.ts` (`pfmerge`)
- Test: `tests/pf.test.js` (new)

**Interfaces:**
- Produces: `pfmerge(dest, sources)` writes the union of `dest` and all `sources`.

- [ ] **Step 1: Failing test:** `pfadd("pd",["own"])`, `pfadd("ps",["x"])`, `pfmerge("pd",["ps"])`, then `assert.equal(await db.pfcount(["pd"]), 2)`.
- [ ] **Step 2: Run** → FAIL (`1 !== 2`).
- [ ] **Step 3: Implement** by including `dest` in the union.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `fix: pfmerge includes the destination's members`.

### Task 13: Pub/Sub listener bookkeeping (D9)

**Files:**
- Modify: `src/core/pubsub.ts`
- Test: `tests/pubsub.test.js` (new, or extend an existing pub/sub test)

**Interfaces:**
- Produces: `unsubscribe(channel)` removes every listener registered for `channel` by this client and resolves to the number removed. `subscribe(channel, listener)` also resolves to an `() => Promise<void>` that removes only that listener (additive, non-breaking).

- [ ] **Step 1: Failing test:** subscribe twice to `dup`, `unsubscribe("dup")`, then `assert.equal(await db.publish("dup","x"), 0)`.
- [ ] **Step 2: Run** → FAIL (`1 !== 0`).
- [ ] **Step 3: Implement** with a `Map<channel, Set<listener>>`.
- [ ] **Step 4: Run** → PASS, plus `test.js`.
- [ ] **Step 5: Commit** `fix: unsubscribe removes every listener for the channel`.

### Task 14: Remote HTTP transport fidelity (D10)

**Files:**
- Modify: `src/index.ts` (`RemoteSSDiskDBClient.request`, `mget`), `src/dashboard.ts` (`/api/rpc` body/response), new `src/core/wire-json.ts`
- Test: `tests/remote-http.test.js` (new)

**Interfaces:**
- Produces: `toWire(value: unknown): unknown` / `fromWire(value: unknown): unknown` in `src/core/wire-json.ts`. Buffers become `{ "$ssdb": "buffer", "base64": "…" }` and back, and `undefined` array slots become `{ "$ssdb": "undefined" }` and back. Both sides of `/api/rpc` use them. A request without `"wire": 2` in the body keeps today's behaviour for old clients.

- [ ] **Step 1: Failing tests:** over `ssdiskdb://`, `set("buf", Buffer.from([0,1,255]))` then `get` returns a `Buffer` equal to the input. `xadd("s",{a:1})` then `xrange("s")` returns 1 entry (no `null.split` crash). `mget(["missing"])` deep-equals `[undefined]`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** and send `wire: 2` from `RemoteSSDiskDBClient`.
- [ ] **Step 4: Run** the file plus `test.js` "Remote Client with URI Integration" → PASS.
- [ ] **Step 5: Commit** `fix: remote HTTP keeps Buffers and omitted arguments`.

### Task 15: Unambiguous hash and sorted-set keys (D1) — needs owner decision 2

**Files:**
- Modify: `src/core/keys.ts` (`dataKey`, `clientDataKey`, `parseKind`), `src/index.ts` (hash/zset methods, `getAllKeysPage`), `src/core/namespace.ts`, `src/dashboard.ts` (key list split), `src/index.ts` open path
- Test: `tests/hash-encoding.test.js` (new)

**Interfaces:**
- Produces: field records keyed `h:<name.length>:<name>:<field>` and `z:<name.length>:<name>:<member>` (decimal length, no padding). Parsing reads the length, then exactly that many characters.
- Produces: `async function migrateFieldKeysV2(db, config)` runs once (meta `field_keys_v2`). It rewrites legacy `h:`/`z:` keys by splitting at the **last** `:`, writes a JSON report of keys whose name or field contained `:` to `<db-folder>/ssdiskdb-migration-field-keys.json`, and is idempotent.

- [ ] **Step 1: Failing tests:** `hset("a:b","c","first")`, `hset("a","b:c","second")` → `hget("a:b","c") === "first"`. `hgetall("profile")` is `{}` while `profile:1001` exists. A legacy folder with `h:user:1:name` reopens and `hget("user:1","name")` returns the value. The migration report lists that key.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the encoding and the migration. The dashboard key list uses `parseKind`/the new parser instead of splitting on the first `:`.
- [ ] **Step 4: Run** the file plus `npm test` → PASS.
- [ ] **Step 5: Commit** `fix: length-prefixed hash and sorted-set field keys with one-time migration`.

### Task 16: RESP command fixes (R1)

**Files:**
- Modify: `src/resp/server.ts` (`dispatch`, parser)
- Test: `tests/resp.test.js` (existing or new)

**Interfaces:**
- Produces: `SET key value [EX s | PX ms] [NX | XX] [GET] [KEEPTTL]`. `NX`/`XX` failure returns nil, and conflicting options return `ERR syntax error`. `MSET k v [k v …]` returns `OK`. `ZADD key score member [score member …]` returns the number added. `ZRANK` for a missing member returns nil. Inline commands (a line without `*`) are split on spaces. `SUBSCRIBE` stays unsupported but returns `ERR SUBSCRIBE is not supported; use the Node API` (document in readme RESP section).

- [ ] **Step 1: Failing tests** (raw TCP, as in the sweep): `SET lock a NX PX 30000` → `OK`; again → nil and `GET lock` → `a`. `SET t v EX 100` → `TTL t` in (90, 100]. `MSET a 1 b 2` → `OK`. `ZADD z 1 a 2 b` → `2`. `ZRANK z nope` → nil. Inline `PING\r\n` → `PONG`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `fix(resp): SET options, MSET, multi-pair ZADD, nil ZRANK, inline commands`.

### Task 17: Full API coverage over gRPC (G1)

**Files:**
- Modify: `proto/*.proto`, `src/grpc/server.ts`, `src/grpc/client.ts`
- Test: `tests/grpc.test.js`

**Interfaces:**
- Produces: RPC `Call(CallRequest{ method: string, args_json: bytes }) returns (CallResponse{ result_json: bytes, undefined: bool })`. The server validates `method` with `getDataOperation` and runs on the Task 1 scoped client (via Task 7 `direct()`), using the same codec as Task 14 `toWire`/`fromWire`. The gRPC client routes every catalog method without a dedicated RPC through `Call`. Existing RPCs stay.
- Produces: `batch` rejects unknown op types, and `scan` rejects `limit < 1`, with `INVALID_ARGUMENT`.

- [ ] **Step 1: Failing test:** over `ssdiskdb+grpc://`, run the sweep's per-family calls (`setnx`, `lpush`/`lrange`, `sadd`/`smembers`, `jsonset`/`jsonget`, `xadd`/`xrange`, `geoadd`/`geodist`, `pfadd`/`pfcount`, `setbit`/`getbit`, `hgetall`, `zcard`) and assert the same results as local. `batch([{type:"nuke",key:"x"}])` rejects.
- [ ] **Step 2: Run** → FAIL ("not implemented by the gRPC transport yet").
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `tests/grpc.test.js test-upgrade.js` → PASS. Update the readme "RPC coverage" table.
- [ ] **Step 5: Commit** `feat(grpc): generic Call RPC covering the whole operation catalog`.

### Task 18: CLI TTL argument parsing and HTTP 400 for bad JSON (C1, H1)

**Files:**
- Modify: `src/cli.ts` (`ttl`/`expire`/`persist` branch ~501-517), `src/dashboard.ts` (`/api/operations` JSON parse)
- Test: `tests/cli.test.js` (existing or new), `tests/auth.test.js`

**Interfaces:**
- Produces: `positionalArgs(args: string[], flagsWithValues: string[]): string[]` in `src/cli.ts`. `ttl`/`expire`/`persist` use it and accept `--remote`/`--grpc`/`--apiKey`/`--serverId` exactly like `db call`, by reusing its connection branch.

- [ ] **Step 1: Failing tests:** `ssdiskdb ttl --path <dir>` exits 1 with the usage message. `ssdiskdb ttl rk --remote http://… --apiKey … --serverId edge` prints `-1` for a remote key without TTL. Malformed JSON on `/api/operations` → 400.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `fix(cli): positional TTL arguments and remote TTL commands; 400 for malformed JSON`.

### Task 19: Dashboard delete for every key type (U1)

**Files:**
- Modify: `src/dashboard.ts` (row Delete button ~1175, `confirmDeleteKey`, `/api/keys` DELETE handler)
- Test: `tests/auth.test.js` (dashboard section)

**Interfaces:**
- Produces: the Delete button shows for every type when the role is not junior. Delete removes the whole logical key (list, set, json, stream, geo, pf) through one `deleteLogicalKey(rawKey: string): Promise<number>` helper on the server, using the Task 8 prefix list.

- [ ] **Step 1: Failing test:** as admin, `DELETE` a list key and a JSON key through the dashboard API, then `type()` returns `"none"` for both. As junior → 403.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; check by hand in the browser.
- [ ] **Step 5: Commit** `feat(dashboard): delete keys of every type`.

### Task 20: Release notes and version (owner decision 1)

**Files:**
- Modify: `package.json` (`version`), `jsr.json`, `readme.md` (header version, "Migration and compatibility"), `CHANGELOG.md` (create if absent)

- [ ] **Step 1:** Bump to the version the owner picks (recommended `0.4.0`). The changelog lists: encryption removed, no built-in login (setup token / `credentials`), SQLite config file, CLI works while the server runs, the S1–S6 security fixes, behaviour changes from Tasks 7, 9, 10 and 15, and the IP-identity namespace change from Task 1.
- [ ] **Step 2:** Run `npm test`, `npm run typecheck`, `npm run site:validate`, `deno check --node-modules-dir=none mod.ts` → all pass.
- [ ] **Step 3: Commit** `chore: release notes for 0.4.0`.
