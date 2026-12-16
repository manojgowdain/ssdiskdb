# SSDiskDB 0.5.0 end-to-end test report

Date: 2026-12-16 · Machine: Windows 11, Git Bash · Server: installed with
`curl -fsSL https://ssdiskdb.js.org/install.sh | bash`, running as the background
service (Windows sign-in entry), data in `~/.ssdiskdb/data`.

Runtimes: Node 20.19.4, Bun 1.3.1, Deno 2.4.5, Python 3.14.7 (uv venv), Go 1.26.4.
Packages from public registries: npm `@manojgowdain/ssdiskdb@0.5.0`,
`jsr:@manojgowdain/ssdiskdb@0.5.0`, PyPI `ssdiskdb==0.1.0`,
`github.com/manojgowdain/ssdiskdb-go v0.1.0`, node-redis, ioredis, redis-py 8.2.1, go-redis v9.24.1.

Secrets (API keys, Redis URL, dashboard admin) are in `test/.env` (git-ignored) and are
not in this report or the logs.

## Summary

**One real bug: Deno over gRPC (JSR) does not work.** Everything else passed.

| Area | Result |
|---|---|
| Install, service, health | pass: 0.5.0 installed; service running; `health` ok; 8971/8972/6379 listen on 127.0.0.1 only |
| Language clients | 15 of 16 client/transport combinations pass; Deno gRPC fails |
| Shared keys across languages | pass |
| Isolation between server IDs | pass |
| Plain HTTP `/v1` (curl) | 27/27 |
| CLI | 42/42 |
| Dashboard HTTP API | 14/14 |
| Dashboard in Chrome | pass: sign-in, Overview, Keys, Connect, Storage, Backups, Allowed servers; no console messages; GIF recorded |

## 1. Language clients

Each run writes, reads and deletes keys under its own prefix (`e2e:<run>:`) and checks
strings + TTL, counters, hashes, lists, sets, sorted sets, JSON, streams, geo, atomic/cas,
scan and error cases, then checks that cleanup left nothing.

| Run | Passed | Failed |
|---|---|---|
| node-embedded-class (`new SSDiskDB(path)`) | 13/13 | — |
| node-embedded-connect (`connect(path)`) | 13/13 | — |
| node-grpc (`ssdiskdb+grpc://`) | 13/13 | — |
| node-http (`ssdiskdb://`) | 13/13 | — |
| node-auth (wrong key, unknown server ID, over gRPC and HTTP) | 3/3 | — |
| node-redis | 14/14 | — |
| ioredis | 14/14 | — |
| bun-grpc | 13/13 | — |
| bun-http | 13/13 | — |
| **deno-grpc** | **0/1** | **connect** |
| deno-http | 13/13 | — |
| python-sync | 13/13 | — |
| python-async (incl. 20 concurrent `incr`) | 4/4 | — |
| redis-py (pipeline, transaction, isolation from main keyspace) | 10/10 | — |
| go-native | 13/13 | — |
| go-redis (pipeline, TxPipeline, WATCH, pub/sub) | 12/12 | — |

Details per check: `node.json`, `bun.json`, `deno.json`, `python.json`, `go.json`.

### FAIL: Deno + gRPC (JSR 0.5.0)

```
$ deno run --allow-net --allow-env main.ts        # connect("ssdiskdb+grpc://…@localhost:8972/e2e-test")
NotCapable: Requires read access to "\\?\C:\project\ssdiskdb\test\deno\proto\ssdiskdb.proto"
$ deno run --allow-net --allow-env --allow-read main.ts
Error: SSDiskDB protobuf schema is missing from this installation
```

Cause: `core/grpc/proto-path.ts` (the JSR source) finds the schema through `__dirname`,
which is undefined in Deno's ESM. It then only tries `proto/ssdiskdb.proto` and the other
fallbacks relative to `process.cwd()`. The JSR package does publish
`/proto/ssdiskdb.proto`, but it is a remote module, which `fs.existsSync` cannot see. So the
Deno gRPC client cannot work unless the user copies the proto file into their working folder.
Possible fix: resolve with `new URL("../../proto/ssdiskdb.proto", import.meta.url)` and load
the schema from its text (fetch it when the URL is remote), or embed the schema as a TS
string so that no file read is needed. Then add a Deno gRPC round trip to CI.

The same code works in Node and Bun (the npm build has `__dirname`).

## 2. Shared keys and isolation (`shared.log`)

Go, Python, Node (gRPC) and node-redis each wrote one `e2e:shared:from-*` key as `e2e-test`.
Go, Python, Node and Redis (signed in as `e2e-test`) each read all four with the right values.
`e2e-other` (native and Redis) and the main Redis keyspace (`service url` password) saw none of
them, and `keys("e2e:shared:*")` as `e2e-other` returned `[]`. A JSON value written natively
reads as JSON text from Redis, as expected.

## 3. HTTP `/v1` with curl (`http.log`): 27/27

Covered: `GET /v1`, `openapi.json` (no auth), POST and GET forms, `?args=`, Basic and
Bearer + `X-Server-Id`, TTL option, `zrevrange …?withScores=true` (doc example),
`PUT/GET/DELETE /v1/kv` incl. bytes as `application/octet-stream`, `atomic`, and the status
codes 400 / 401 / 403 (wrong key; my key with another ID) / 404 (unknown operation, with the
documented message; missing kv) / 405, plus isolation between server IDs.

## 4. CLI (`cli.log`): 42/42

`--version`, `--help`, `db methods [--json]`, `db call` (set/get/hset; bad JSON and unknown
method fail; `del` refused without `--yes`, works with it), `expire`/`ttl`/`persist`,
`scan [--type]`, `info [--count-keys]`, `usage --top`, `health`, `check`, `backup`, `verify`
(and a truncated backup fails), `export`, `import` (refused without `--yes`; into a temp
folder with it, and the key is there), `server add` with a custom key / `list` / `remove`
(the key works over HTTP, then gets 403 after removal), `service status|url|logs`.

## 5. Dashboard

- HTTP API (`dashboard-api.log`), 14/14: 401 before sign-in and for a wrong password; sign-in,
  session, overview, keys under `namespace=e2e-test` (seeded `e2e:dash:*` string/hash/zset/list),
  search, connection, storage, backups, servers (lists `e2e-test`), stats, logout, 401 after logout.
- Chrome (recording: `ssdiskdb-dashboard-e2e.gif`, 23 frames). The admin account was reset
  with `ssdiskdb credentials` at the user's request (username and password are in `test/.env`).
  - Sign-in through the Account form works; the sidebar shows the user and the `admin` role.
  - **Overview**: 4 keys in 1 namespace, keys by type (hash, list, sorted set, string = 1 each),
    storage used, live counters.
  - **Keys**: the four seeded `e2e:dash:*` keys under namespace `e2e-test`, with type,
    value and expiry (the string shows "in 51 min" for its 1-hour TTL).
  - **Connect**: SSDiskDB URL, HTTP, Redis URL, gRPC and per-language snippets for the
    chosen server ID.
  - **Storage**: size by type and by namespace (`e2e-test` 196 B), files on disk, largest keys.
  - **Backups**: no backups yet; schedule and bucket settings.
  - **Allowed servers**: `e2e-test` and `e2e-other`, keys hidden behind "Show". Both are
    "Offline": that is documented (`dashboard.mdx:264-324`), since only a connected Node client sends
    heartbeats.
  - Console: no messages (errors or otherwise) from sign-in through every page.
- Note: the Connect page fills in the selected server's **API key by default** ("Fill in the API
  key" is ticked), so the key is on screen and in the GIF (`e2e-other`'s test key). Consider
  leaving that box unticked by default, the way Allowed servers hides keys.

## 6. Doc mismatches and notes

1. **Deno page claims gRPC works.** `docs/src/pages/deno.tsx` (description, and "Talks to:
   HTTP, HTTPS or gRPC") and `docs/content/sdks/index.md` ("also JSR for Deno … gRPC").
   Fix the bug above, or say HTTP only for Deno.
2. **Deno inside a folder with a `package.json`.** `deno run` with the JSR package fails with
   "Could not find a matching package for 'npm:@grpc/proto-loader@^0.8.1' in the node_modules
   directory" when any parent folder has a `package.json`. Adding `deno.json` with
   `{"nodeModulesDir": "none"}` fixes it. Worth a line on the Deno page.
3. **go-redis is documented as untested, but it works** for everything tried, including
   pipelines, `TxPipelined`, `WATCH` and pub/sub. The docs could say so.
4. **`ssdiskdb scan` prints raw storage keys** (`s:e2e:cli:a`, `h:e2e%3Acli%3Ah:role`). The
   substring filter matches the decoded name, so `docs/content/developer-tools/cli.md`'s
   example works, but the docs don't mention the output format.
5. **Secrets on screen.** `ssdiskdb server list` prints every API key in full (the
   dashboard's Allowed servers page hides them; its Connect page shows them by default). The installer
   and `service logs` print the Redis password / one-time setup link. Consider masking
   in `server list` (with a `--show-keys` flag).
6. Python and Go READMEs say `redis://localhost:6379` (no password) opens the main keyspace,
   but the service always sets a generated password, so that URL is refused. Point to
   `ssdiskdb service url` instead.
7. The README's "One name, several types / no `WRONGTYPE`" is accurate. My first Redis test
   expected `WRONGTYPE` and was corrected to match the docs (`resp.md#types`).
8. Help text says `start` binds `0.0.0.0` by default while `service install` binds
   `127.0.0.1`. Both are correct and documented. The service did bind loopback only.

## Environment notes

- A second agent session ran the same plan at the same time (10:45–11:06). It re-ran the
  installer (restarting the service), rotated the `e2e-test` key and rewrote `test/.env`. All
  results above come from a full re-run after I created new keys at 11:15. Its own scripts are still in
  the folder (`node/test.mjs`, `node/suite.mjs`, `bun/test.mjs`, `deno/test.ts`,
  `python/test_e2e.py`, `go/main.go`). It also edited `.gitignore`, `sdk/package.json` and
  `sdk/tests/package-metadata.test.js`, which this run did not touch or check.
- The Python launcher's registered 3.14/3.13/3.10 installs are missing; uv's CPython 3.14.7 was used.

## How to re-run

```bash
cd test
(cd node && node --env-file=../.env run.mjs)
(cd bun && bun --env-file=../.env run.mjs)
(cd deno && deno run --allow-net --allow-env --allow-read=.. --allow-write=../results --env-file=../.env run.ts)
python/.venv/Scripts/python.exe -I python/run.py
(cd go && go run ./run)
bash cli/http.sh; bash cli/cli.sh; bash cli/dashboard-api.sh
```

Uninstall the service when done: `ssdiskdb service uninstall` (keeps the data).

## 7. Fixes made after this report (uncommitted, for 0.5.1)

| Finding | Fix |
|---|---|
| Deno gRPC: schema not found | Schema embedded in `sdk/core/grpc/proto-schema.generated.ts` (`scripts/embed-proto.cjs`, `--check` runs in `npm test`); client and server use `protoLoader.fromJSON`; `proto-path.ts` removed; CI step "Deno, over gRPC". Verified from source in Deno: the schema error is gone. On local Deno 2.4.5 the call then fails in Deno's own `node:http2` (`getDefaultSettings` not implemented); Bun over gRPC passes from source. |
| Deno page claims gRPC | `docs/src/pages/deno.tsx`: gRPC needs 0.5.1+ and a recent Deno; `nodeModulesDir: "none"` tip |
| go-redis "not tested" | `resp.md`, `sdks/go.md`, Redis-alternative FAQ: tested with v9.24.1, list of what works |
| `scan` output undocumented | `developer-tools/cli.md` and `--help` describe storage keys and `%3A` |
| `server list` prints keys | Shortened by default, `--show-keys` for full; test in `tests/cli.test.js`; docs updated |
| Connect page shows key by default | "Fill in the API key" starts unticked; `Connect.test.tsx`; bundle re-embedded (only `!0`→`!1` changed) |
| READMEs: passwordless Redis URL | Python and Go READMEs point to `ssdiskdb service url` |

Checks: `npm test` 259/259, dashboard UI 75/75, `tsc` (sdk, ui, docs), `deno check mod.ts`, `deno publish --dry-run` (includes the generated schema).

**CI confirmation (2026-12-16):** run #50 of CI on branch `fix/deno-grpc-schema-and-e2e-findings`
(commit 5319662), started by hand, passed every job. The new step "Deno, over gRPC, with network
and environment permissions" ran on the latest Deno 2 with only `--allow-net --allow-env` and
printed `Asha` / `4`. So the Deno gRPC fix works end to end; the `http2.getDefaultSettings` gap is
limited to older Deno (2.4.5 here).
