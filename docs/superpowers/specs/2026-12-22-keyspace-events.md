# Keyspace events (Phase 12, step 12.7)

Status: done, 2026-12-23. Parent design: section 2.6 of
`2026-12-19-all-in-one-cluster-backups.md`.

## Decisions

- **Redis channels and flags.** `__keyspace@0__:<key>` carries the event
  name, `__keyevent@0__:<event>` carries the key. Flags are Redis'
  `notify-keyspace-events` letters (`KE g$lshzxetd A`, `m`/`n` accepted but
  never published). Off by default.
- **Setting:** `CONFIG SET notify-keyspace-events` at run time (not saved, as
  in Redis), `--notify-keyspace-events` / `SSDISKDB_NOTIFY_KEYSPACE_EVENTS`
  at start. One value for the whole server (an atomic in `Core`).
- **Namespaces:** events are published inside the key's namespace
  (`client:<id>:__keyspace@0__:<key>`), so an app's subscribers see their own
  keys without the prefix, and nobody else's. Unscoped keys publish on the
  bare channels.
- **Only real changes publish.** Every write goes through `commit_batch`,
  which sets a task-local "wrote" flag; an event is published only when the
  command wrote. Operations whose reply counts changes (`SADD`, `SREM`,
  `EXPIRE`, `HDEL`, …) also publish nothing on 0, because some of them
  rewrite their record unchanged. `DEL`/`UNLINK`/`mdelete` check which keys
  exist first, so each deleted key gets one `del`.
- **Two surfaces, one mechanism.** Native operations publish from a hook
  around `dispatch::dispatch` (op name → Redis event: `zset` → `zadd`,
  `cas` → `set`, …). A RESP command runs its operations in a task-local
  "RESP command" scope that silences the hook, then publishes the command's
  own Redis event names (`LMOVE` → `lpop`/`rpush`, `SMOVE` → `srem`/`sadd`,
  `ZADD INCR` → `zincr`, `XGROUP CREATE` → `xgroup-create`, …).
- **Expired:** published by the sweeper and by lazy expiry on read.
- **Not covered yet:** `atomic` and `batch`, and the 1.0 queue, lock and
  native stream-group operations (they bypass `dispatch`). Blocking pops
  publish `lpop`/`rpop` through the native hook.

## Tests

core `keyspace::tests` (flag parsing, namespaced native events, no event
without a change, deleted-key check, expired by read and by sweep); server
`resp::tests::keyspace_events_use_redis_names` (CONFIG SET/GET, Redis names,
LMOVE, unchanged SADD, multi-key DEL, EXPIRE); Playwright
`tests/api/keyspace-events.spec.ts` (CONFIG SET over RESP, SSE subscriber,
native writes).
