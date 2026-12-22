# SDK helpers and dashboard pages for queues, topics and locks (step 12.9)

Steps 12.4 to 12.6 added event topics, job queues and locks to the engine as
native operations. This step makes them pleasant to use from the four
first-party SDKs and visible in the dashboard.

## SDK helpers

Each helper is a thin layer over the engine's operations, called through the
client's generic operation call (`Call` over gRPC, `/api/rpc` over HTTP). So
every helper works on both transports, and no proto change is needed.

| Helper | Node.js | Python | Go | Rust |
|---|---|---|---|---|
| any operation | `db.call(op, ...args)` | `db.execute(op, *args)` | `db.Do(ctx, op, args...)` | `db.execute(op, args)` |
| queue | `db.queue(n)` | `db.queue(n)` | `db.Queue(n)` | `db.queue(n)` |
| worker loop | `queue.process(fn, {concurrency})` | `queue.process(fn, concurrency=)` | `queue.Process(ctx, fn, opts)` | `queue.process(fn, Process{..})` |
| topic | `db.topic(n)` | `db.topic(n)` | `db.Topic(n)` | `db.topic(n)` |
| consumer | `topic.group(g).consume(fn)` | `.consume(fn)` | `.Consume(ctx, fn, ...)` | `.consume(fn, block).await` |
| lock | `db.lock(n)`, `db.withLock(n, fn)` | `db.lock(n)`, `with db.with_lock(n)` | `db.Lock`, `db.WithLock` | `db.lock`, `db.with_lock` |
| leader | `db.electLeader(g)` | `db.elect_leader(g)` | `db.ElectLeader` | `db.elect_leader` |
| pub/sub | `publish`, `subscribe`, `psubscribe`, `request` | `publish`, `request` | `Publish`, `Request` | `publish`, `request` |

Rules shared by all four:

- **Worker loops** (`process`, `consume`) reserve or read with a blocking
  call (`block`, default 5 s), so an idle worker makes one request per wait,
  not a busy loop. `stop()` stops taking new work and waits for the work in
  hand. A server that cannot be reached is retried after one second.
- **`process`**: the handler's return value acks the job as its result; an
  error or exception fails the attempt (the server applies retries and
  backoff). Each slot of `concurrency` holds one job at a time.
- **`consume`** creates the group from new entries (`$`) if it does not exist,
  and acks an entry after its handler returns. A failed handler leaves the
  entry pending, so `claimIdle`/`xautoclaim` can hand it to another consumer.
- **`withLock`** waits for the lock (default 10 s), renews the lease every
  third of its TTL while the function runs, and releases it afterwards; the
  function gets the lease with its fencing token.
- **`electLeader`** campaigns every third of the TTL until stopped, and
  resigns on stop. `isLeader` is false once the lease has run out, even if
  the server could not be reached to renew it.
- Names of workers, consumers and lock owners default to a random name per
  object; callers can set them.

Pub/sub: Node.js subscribes over gRPC (the `Subscribe` server stream) and
HTTP (`GET /v1/subscribe`, Server-Sent Events, read with `fetch`, so it also
works in browsers). Python, Go and Rust publish and send requests; a
subscribe method for them is left for later (use a Redis library on the RESP
port meanwhile).

## Engine additions

Four read-only operations, so the dashboard can list what exists:

- `queueNames` `[]`: the queues of the caller's namespace (at most 1000).
- `streamNames` `[]`: the streams.
- `lockNames` `[]`: `[{name, kind: "lock" | "election"}]`.
- `xrevrange` `[key, end = "+", start = "-", count]`: entries newest first,
  read as RESP `XREVRANGE` already does.

They scan one storage prefix (`q:`, `x:`, `lk:`, `le:`) from the namespace
prefix onwards with a limit. No storage prefix changes.

## Dashboard

Three pages in the Data group, built on `POST /api/operations`, so they work
for this server and for a remote one:

- **Queues**: every queue with its counts per state and paused state; the
  oldest 50 jobs of a state; pause/resume, and retry or remove a job for
  accounts that can write.
- **Streams**: every stream with entries, groups, pending and largest lag;
  for one stream its consumer groups and newest 20 entries.
- **Locks**: every lock and leader election with its holders, fencing token
  and expiry.

The pages refresh every 5 seconds. The dashboard's embedded operation list
(`operations.json`, used to check `POST /api/operations`) now includes the
1.0 stream, queue and lock operations; before, the Operations page listed
them but refused to run them.

## Tests

- Node: `playwright/tests/api/node-sdk-helpers.spec.ts` (both transports).
- Python: `python-sdk/tests/test_integration.py` (both transports).
- Go: `go-sdk/helpers_test.go` (run with `SSDISKDB_TEST_URL`).
- Rust: `rust-sdk/tests/integration.rs` (`helpers`, inside `every_operation`).
- Engine: `record_names_list_one_namespace` in `ssdb-core`.
- Dashboard: `web/src/pages/Modules.test.tsx`, and
  `playwright/tests/dashboard/modules.spec.ts` in Chromium.
