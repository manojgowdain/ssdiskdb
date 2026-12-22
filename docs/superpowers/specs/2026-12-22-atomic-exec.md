# Atomic MULTI/EXEC and WATCH (Phase 12, step 12.8)

Status: done, 2026-12-23. Parent design: section 2.7 of
`2026-12-19-all-in-one-cluster-backups.md`.

## Before

`EXEC` ran the queued commands one by one under the RESP gate: isolated from
other Redis connections, but each command committed its own batch, so a crash
halfway left part of the transaction applied, and an HTTP/gRPC write could
land between two queued commands. `WATCH` compared fingerprints once, before
the commands ran.

## Decisions

- **Staged writes.** `ssdb_storage::staged(f)` runs `f` with a task-local
  overlay in `AsyncStorage`: `write` puts the batch into the overlay instead
  of the store, and `get`, `multi_get` and `iter` read the overlay merged over
  the store (range reads ask the store for `limit + staged deletes` so the
  merge stays exact). The overlay becomes one `Batch`.
- **One batch.** `Core::run_staged` runs the queued commands staged and
  returns their writes and keyspace events (held back by a task-local list);
  `Core::commit_staged` writes the batch through `commit_batch` (waiters,
  cache and write counting happen once, at commit) and then publishes the
  events. A crash leaves all or nothing.
- **Inside the transaction**: `commit_batch` only stages (no waiter wake-up,
  no cache update), and `cached_get` reads through without caching, so
  nothing uncommitted is visible outside.
- **WATCH twice.** Fingerprints are checked before running (as before) and
  again after running, outside the overlay, just before the commit. A write
  from a native client during `EXEC` drops the whole transaction (`*-1`),
  with nothing written and no events. Between that second check and the
  batch write there is no await on other writers' locks, so the window is the
  length of one storage write.
- **Unchanged:** run-time errors don't undo (Redis semantics); queueing errors
  abort with `EXECABORT`; the RESP gate still serializes Redis connections.
- **Not covered:** snapshot reads (`StorageSnapshot::get`, used by scans
  such as `SCAN`/`KEYS` inside `MULTI`) don't see staged writes.

## Tests

storage `asyncs::staged_tests` (overlay reads, limits both directions,
nothing written until the batch); core `exec::tests` (commands see each
other, other readers don't, commit applies everything; a dropped
transaction leaves nothing and publishes nothing); server
`resp::tests::exec_runs_staged_and_watch_aborts`; Playwright
`tests/api/resp-transactions.spec.ts` (WATCHed key changed through the HTTP
API aborts EXEC).
