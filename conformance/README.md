# Conformance

Language-neutral checks that any SSDiskDB server must pass: the Node 0.5
server today, the Rust engine in 1.0.0.

| File | What |
|---|---|
| [errors.md](errors.md) | The error contract (codes, gRPC status, HTTP status). |
| `release-drill.mjs` | One copy of a 0.5 folder goes 0.5 → 1.0 → 0.5 → 1.0, with the suites after every switch. |
| `ingress/` | The simple `ssdiskdb://` address, REST and Redis clients through one TLS name (nginx). |
| `run.mjs`, `run.sh`, `run.ps1` | The runner: runs the client suites in [`../test/`](../test/) against one server. |

## Running

```sh
# Against a server you started yourself:
SSDISKDB_URL=ssdiskdb://<api-key>@127.0.0.1:8971/<server-id> \
SSDISKDB_API_KEY=<api-key> \
conformance/run.sh

# Against a throwaway Node 0.5 server (legacy/node-0.x/dist, temporary folder, free ports):
conformance/run.sh --local
```

```powershell
$env:SSDISKDB_URL = "ssdiskdb://<api-key>@127.0.0.1:8971/<server-id>"
$env:SSDISKDB_API_KEY = "<api-key>"
.\conformance\run.ps1          # or: .\conformance\run.ps1 -Local
```

| Variable | |
|---|---|
| `SSDISKDB_URL` | Required. HTTP connection URI; the path is the server ID. |
| `SSDISKDB_API_KEY` | Required. API key of that server ID. |
| `SSDISKDB_GRPC_URL` | Default `ssdiskdb+grpc://<key>@<host>:8972/<id>`. |
| `SSDISKDB_REDIS_URL` | Default `redis://<id>:<key>@<host>:6379`. |
| `SSDISKDB_OTHER_URL` | A second server ID on the same server. Without it the isolation checks are skipped. |
| `SSDISKDB_REDIS_MAIN_URL` | The RESP main keyspace (`redis://:<listener-password>@host:port`). Without it one redis-py check is skipped. `--local` sets it. |
| `CONFORMANCE_SUITES` | Comma list of suites to run (default: all), e.g. `node,python`. |
| `CONFORMANCE_CLIENT` | `local` (default): the working-copy clients. `npm`: the published ones (npm, PyPI, the Go module in `go.mod`, JSR). |
| `CONFORMANCE_PYTHON` | Python used to create `test/python/.venv` (default `py` on Windows, `python3` elsewhere). |

Tools needed: Node, Python ≥ 3.9, Go, Bun, Deno. Every installed package
stays in git-ignored folders; no `package.json`, `go.mod` or lock file is
changed:

| Suite folder | Local client | How |
|---|---|---|
| `test/node` | `legacy/node-0.x/` | `npm install --no-save ../../sdk` |
| `test/python` | `python-sdk/` | `.venv` with `pip install -e` |
| `test/go` | `go-sdk/` | `GOWORK=test/go/tmp/go.work` |
| `test/bun` | `legacy/node-0.x/` | junction in `node_modules` |
| `test/deno` | `legacy/node-0.x/mod.ts` | import map in `test/deno/tmp/` |

Build the working copy first (`cd legacy/node-0.x && npm run build`): `--local` and
`CONFORMANCE_CLIENT=local` both use `legacy/node-0.x/dist`. The runner skips embedded
mode (`SSDISKDB_EMBEDDED=0`), because embedded mode does not test the server.

## Suites

| Suite | Runs | Covers |
|---|---|---|
| `node` | `test/node/test.mjs` | JS client over gRPC and HTTP, isolation, bad key, node-redis, ioredis |
| `shared` | `test/node/run.mjs` → `test/shared/suite.mjs` | The runtime-agnostic feature suite, bad credentials, Redis commands |
| `python`, `python-shared` | `test/python/test_e2e.py`, `run.py` | Python client (sync and asyncio), redis-py |
| `go`, `go-shared` | `test/go` (`go run .`, `go run ./run`) | Go client, go-redis |
| `bun`, `bun-shared` | `test/bun/test.mjs`, `run.mjs` | JS client under Bun, Bun's `RedisClient` |
| `deno`, `deno-shared` | `test/deno/test.ts`, `run.ts` | JS client from JSR under Deno |

All suites read `test/.env` when it exists, but variables already set win,
so each one still runs on its own the way it did before.
