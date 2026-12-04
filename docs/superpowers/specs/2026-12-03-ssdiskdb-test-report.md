# SSDiskDB feature inventory and test report — 2026-12-03

> Contains details of unfixed security defects. Keep it out of the public
> repository (or the published site) until the P0 fixes in
> `docs/superpowers/plans/2026-12-03-ssdiskdb-findings-fix-plan.md` ship.

## 1. What changed in this session (already done, tested)

| Change | Result |
|---|---|
| Removed the `production-ready` npm keyword while known auth gaps remain | `tests/package-metadata.test.js` guards it |
| No built-in `manoj`/`manoj` login. Admin is created first via `ssdiskdb credentials` or a one-time `/setup?token=` link printed by `start` (or `SSDISKDB_USERNAME`/`SSDISKDB_PASSWORD` on first start) | `tests/first-run-setup.test.js` (7 tests) and a Chrome walkthrough |
| Client-side encryption removed: `encryptionKey`, `ssdiskdb+encry://`, `ssdiskdb+grpc+encry://` throw; values encrypted by 0.3.x raise `LegacyEncryptedValueError` | `tests/config-store.test.js` |
| SQLite (`better-sqlite3` ~12.4.1) + LevelDB: accounts, sub-accounts, allowed servers, dashboard sessions and the control endpoint live in `<db-folder>/ssdiskdb-config.sqlite`. Older `config:*` LevelDB keys are imported once | `tests/config-store.test.js` |
| CLI and dashboard at the same time: config commands use SQLite directly; `db call`/`ttl`/`expire`/`persist` are forwarded to the running server over a loopback, token-protected channel | `tests/multi-session.test.js` (2 tests) |
| Fixed along the way: remote dashboard login accepted a local path as "connection URI"; Basic auth split on the last `:`; deleting a missing sub-account/server reported success; piped admin password was lost by the CLI prompt; setup page "Create admin account" button unreachable on short screens; stale encryption wording in dashboard/docs/site | tests above + Chrome |

Automated suite: **74/74 pass** (`npm test`), `npm run typecheck` clean,
`npm run site:validate` clean (57 routes), `deno check mod.ts` and the Deno test
pass with `--node-modules-dir=none`.

## 2. Feature inventory

| Area | Features |
|---|---|
| Data API (84 catalog operations) | Strings and keys (29): get set setnx getset append strlen del unlink exists expire expireat pexpire ttl pttl persist type rename renamenx keys randomkey dbsize mget mset msetnx mdelete batch scan getAllKeys getAllKeysPage · Counters (4) · Hashes (11) · Sorted sets (8) · Lists (7) · Sets (5) · Bits (5) · HyperLogLog-style exact sets (3) · Geo (3) · Streams (3) · JSON (3) · stats · flush/flushall |
| Local-only | MULTI/EXEC/DISCARD/WATCH, Pub/Sub (subscribe/psubscribe/publish/…), bounded LRU cache, TTL worker, streamScan |
| Transports | In-process; remote HTTP JSON-RPC (`ssdiskdb://`); gRPC (`ssdiskdb+grpc://`, 25 RPCs, TLS/mTLS); RESP2 subset (about 60 commands, password, TLS); loopback control channel (new) |
| Dashboard | First-run setup, local/remote login, key explorer (search, type/namespace filters, paging), View, Add (string/hash/zset), Delete (string/hash/zset), Flush, Data Operations (all catalog ops, confirmation for destructive), Allowed Servers (add/block/reissue/remove/copy URI), Sub-accounts (junior/senior), in-app docs, roles |
| CLI | start (local / `--remote` / `--grpc`, RESP flags), credentials, server add/remove/list, subaccount create/remove/list, db methods, db call (local/forwarded/`--remote`/`--grpc`/URI), ttl, expire, persist |
| Security | API keys per server ID or IP, namespaces `client:<id>:`, dashboard roles, session cookies (HttpOnly, SameSite=Strict), TLS for gRPC/RESP/dashboard |

## 3. Sweep results

Scripts are in the session scratchpad (`probe/probe.cjs`, `probe/cli-resp.cjs`).

| Surface | Pass | Defects / gaps |
|---|---|---|
| Library, local (66 checks) | 47 | 19 defects |
| Remote HTTP URL (66) | 38 | 26 defects; MULTI and Pub/Sub unsupported by design |
| gRPC (56) | 20 | 22 operations unimplemented; 2 validation gaps |
| CLI (48) | 45 | 2 defects, 1 note |
| RESP (66) | 51 | 15 failures (8 distinct defects; the rest cascaded from `SET NX`) |
| Dashboard HTTP API (27) | 20 | CSRF, malformed JSON → 500, no login throttling |
| Dashboard in Chrome | setup (token prefill, token stripped from URL, length + mismatch validation), login/logout, wrong password, key search, type filters, View, Add, Delete modal, Data Operations, junior read-only UI, masked keys for junior, remote-URI login confined to namespace, CLI↔dashboard round trip | stored XSS (below), hash name collision visible in key list, Delete missing for 6 types |

## 4. Findings

### P0 — security

| ID | Finding | Evidence |
|---|---|---|
| S1 | **Remote callers choose their namespace.** `validateApiKey` accepts a key that matches the caller's *IP* registration, then `/api/rpc` and gRPC use whatever `X-Server-Id` / `x-ssdiskdb-server-id` the caller sent. `Local` gives the unscoped root keyspace. Any IP-registered key can read/write root data or any other tenant, and `flush` over RPC wiped root data. | `src/dashboard.ts` `/api/rpc` (`serverId !== "Local" ? scopedClient : client`), `src/grpc/server.ts:95`, `src/core/auth.ts:27-33`; probe "IP-registered key + X-Server-Id: Local", "impersonate", "flush" |
| S2 | **Prototype pollution** via JSON paths: `jsonset(key, v, "$.__proto__.x")` sets `Object.prototype.x` in the server process (reachable over remote HTTP RPC and the dashboard). | `src/index.ts` `jsonset`/`jsondel` segment walk |
| S3 | **Stored XSS in the dashboard**: server addresses and API keys are interpolated into inline `onclick="...('${...}')"`; sub-account usernames likewise. Address `x"><img src=x onerror=...>` runs on render. **A senior account can add such a server and run script in the admin's session.** | `src/dashboard.ts` ~1377-1387, ~1870; Chrome: `__xss4`, `__xss5`, `__xss6` all fired |
| S4 | **Namespace collision**: server ID `ten:b` reads keys that tenant `ten` wrote as `b:…` (`client:ten:b:secret`). | `src/core/namespace.ts:10`; probe |
| S5 | **CSRF**: state-changing dashboard APIs accept `text/plain` cross-origin POSTs with the cookie; no Origin check. SameSite=Strict does not help against other `localhost` ports (same site). | HTTP sweep |
| S6 | No login throttling; unsalted SHA-256 password hashes. | HTTP sweep (15 wrong passwords → all 401); `src/core/config-store.ts` `hashPassword` |

### P1 — data correctness

| ID | Finding |
|---|---|
| D1 | Hash/sorted-set key encoding `h:<name>:<field>` is ambiguous: `hgetall("profile")` returns fields of `profile:1001`; `hset("a:b","c")` and `hset("a","b:c")` are the same record. Dashboard shows `profile > 1001:email`. |
| D2 | `keys()`, `dbsize()`, `randomkey()` count only strings; **remote clients always get `[]`/0** because root `keys()` skips `s:client:*`. `type()` returns `none` for JSON/geo/stream/pf keys. |
| D3 | `incr` on a non-numeric value silently overwrites it (JSON object → 1); `incr("k","5")` returns `"15"` (string concat); `incrby(1.5)` accepted. |
| D4 | `del()`/`unlink()` return 1 for missing keys (RESP `DEL` counts wrong). |
| D5 | Streams: `xread` start is inclusive (Redis: exclusive); duplicate/decreasing explicit IDs accepted; auto IDs use `entries.length+1` as the sequence. |
| D6 | `pfmerge(dest, …)` drops `dest`'s own members. |
| D7 | `zset` accepts a non-numeric score silently; `geoadd` accepts latitude 100; `setbit` has no offset cap (2^26 allocates ~8 MB; larger values are a remote DoS). |
| D8 | MULTI: only set/del/incr queue (hset etc. run immediately); `incr` returns `0` instead of `"QUEUED"`; **MULTI on the server process queues remote clients' writes**, and DISCARD drops them. |
| D9 | Pub/Sub: a second `subscribe()` on a channel leaks the first listener after `unsubscribe()`. |
| D10 | Remote HTTP transport: omitted optional args become `null` and bypass defaults (`xrange(key)` crashes with `null.split`); `Buffer` values come back as `{type:"Buffer",data:[…]}`; `mget` returns `null` instead of `undefined`. |

### P2 — protocol and tooling gaps

| ID | Finding |
|---|---|
| R1 | RESP `SET` ignores `EX`, `NX`, `XX` (NX **overwrites**: breaks `SET lock id NX PX 30000`); no `MSET`; `ZADD` handles one pair; `ZRANK` missing → `-1` not nil; no inline commands; no `SUBSCRIBE`. |
| G1 | gRPC implements 25 of 84 operations; `batch` accepts unknown op types; `scan({limit:0})` accepted. |
| C1 | CLI `ttl`/`expire`/`persist` take the key positionally (`ttl --path X` looks up key `--path`) and ignore `--remote`/`--grpc`. |
| H1 | Malformed JSON body on `/api/operations` → 500 (should be 400). |
| U1 | Dashboard Delete only for string/hash/zset; lists, sets, JSON, streams, geo, pf can only be deleted via Data Operations. |
| T1 | Local Deno `nodeModulesDir: "auto"` clashes with npm's `node_modules/better-sqlite3`; `deno check --node-modules-dir=none mod.ts` works. |

### Decisions needed from the owner

1. **Version**: removing encryption and the built-in login are breaking → release as `0.4.0` with a changelog entry?
2. **D1 storage format**: new unambiguous hash/zset key encoding plus a one-time migration (recommended in the plan) vs. documenting the limitation.
3. **S1 root access**: should any remote identity ever reach the unscoped keyspace? The plan removes it (remote = always namespaced).
