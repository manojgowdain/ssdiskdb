# Job queues, engine side (Phase 12, step 12.5)

Status: done, 2026-12-22. Parent design: section 2.4 of
`2026-12-19-all-in-one-cluster-backups.md`.

## Decisions

- **Native API, not BullMQ's wire format.** BullMQ's library needs Redis Lua
  (`EVAL`), which is out of scope. Queues are 17 operations (`queueAdd`,
  `queueReserve`, `queueAck`, `queueFail`, …) next to the 95 frozen ones, in
  `ssdb-server/src/queues_api.rs`, reached through HTTP RPC, REST, gRPC
  `Call` and the dashboard (category "Queues"). No `data.proto` change.
- **One record per queue**, `q:<escaped name>`, a new storage prefix (only new
  prefixes are allowed). It holds jobs, repeat definitions, the pause flag
  and the rate window as JSON, and is read-modified-written under the queue's
  key lock, so a job is never reserved twice. Fits queues of up to tens of
  thousands of waiting jobs; finished jobs are bounded by `queueKeep`
  (default 1000 completed and 1000 dead).
- **Pull with leases** (SQS-style), not push: `queueReserve` holds a job for
  a visibility timeout; an expired lease counts as a failed attempt. The SDK
  `process(fn, {concurrency})` loop is built on this in 12.9.
- **Housekeeping on access**: every operation first promotes due delayed
  jobs, expires leases, adds due repeat runs and trims finished jobs. No
  background task, so nothing runs for queues nobody uses.
- **Blocking reserve**: `block` (≤ 60 s) waits on the 12.2 waiter registry
  (new `WaitKey::Queue`) and wakes early when a delayed job or repeat comes
  due.
- **Repeats** (`every` ms or five-field UTC cron, `limit`): one run at a time
  per repeat; missed runs while nobody called are not replayed (one run, then
  the next future time).
- **Rate limit**: a sliding window of start times (`max` per `per` ms), not
  the GCRA limiter: GCRA counts requests, here we count job starts inside the
  queue record, atomically with the reserve.
- **Namespace flush** now also removes `q:` and `xg:` records of that
  namespace (`keys::parse_side_record_key`); the `xg:` part fixes a 12.3 gap.

## Tests

core `cron::tests`, `queue::tests` (priority, dedupe, ack, retries with
exponential backoff, lease expiry, dead letters, retry, delay, pause, rate
limit, repeat with limit, keep), `queue::flush_tests`; server
`queues_api::tests` (native API, namespaces, errors, blocking reserve);
Playwright `tests/api/queues-http.spec.ts`.
