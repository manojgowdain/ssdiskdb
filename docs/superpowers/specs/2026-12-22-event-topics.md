# Event topics, engine side (Phase 12, step 12.4)

Status: done, 2026-12-22. Builds on [stream consumer groups](2026-12-22-stream-groups.md).

## Decision

A topic is a stream with consumer groups. 12.3 gave groups to Redis clients;
12.4 gives them to the **native API**, so the SSDiskDB SDKs, `curl` and the
dashboard can use them. The SDK helper (`db.topic("orders").group("billing")
.consume(fn)` with auto-ack and replay) is built on these operations in **12.9**,
together with the other SDK helpers, so the five SDKs change once.

## No contract change

The 95 frozen operations (`engine/crates/ssdb-server/catalog.json`,
generated from 0.x and checked by CI) are untouched. The new operations are a
second list in `ssdb-server/src/streams_api.rs`; `catalog::find_data()` looks
in both. They are reached the same way as every operation: HTTP RPC
(`/api/rpc`), REST `POST /v1/<name>` (`GET` for the read-only ones), gRPC
`Call`, and the dashboard's Operations page (category "Streams"). No
`data.proto` change, so no SDK stub is regenerated. Keys are scoped to the
caller's server ID like every other operation.

## Operations

Arguments are a JSON array, as for the other operations.

| Operation | Arguments | Result |
|---|---|---|
| `xlen` | `[key]` | entries |
| `xdel` | `[key, [id…]]` | deleted |
| `xtrim` | `[key, {maxlen} \| {minid} \| {maxage}]` | removed |
| `xgroupCreate` | `[key, group, id = "$", {mkstream}]` | `true` (`BUSYGROUP` error if it exists) |
| `xgroupDestroy` | `[key, group]` | whether it existed |
| `xgroupSetId` | `[key, group, id]` | `true`: rewind a group (replay) or skip ahead |
| `xgroupCreateConsumer` / `xgroupDelConsumer` | `[key, group, consumer]` | created / pending entries dropped |
| `xreadgroup` | `[group, consumer, {key: ">" \| id}, {count, noack, block}]` | `[{key, entries}]` |
| `xack` | `[key, group, [id…]]` | acknowledged |
| `xpending` | `[key, group]` → summary `{count, first, last, consumers:[{name, pending}]}`; `[key, group, {start, end, count, consumer, idle}]` → `[{id, consumer, idle, deliveries}]` | |
| `xclaim` | `[key, group, consumer, minIdleMs, [id…], {idle, time, retryCount, force, justId}]` | entries (or IDs) |
| `xautoclaim` | `[key, group, consumer, minIdleMs, start = "0-0", {count, justId}]` | `{next, entries, deleted}` |
| `xinfoGroups` | `[key]` | `[{name, consumers, pending, lastDeliveredId, lag}]` |

**Blocking:** `xreadgroup` with `block` (ms, at most 60 000) and only `">"`
IDs waits for an `xadd` using the 12.2 waiter registry, so a consumer can
long-poll over HTTP or gRPC; it returns `[]` at the timeout.

**Replay:** stream IDs are `<ms>-<seq>`, so replay from a time is
`xread [{key: "<ms>-0"}]`, and a group replays with `xgroupSetId [key, group,
"<ms>-0"]` (or `"0-0"` for everything). **Retention:** `xtrim {maxage}`.

## Tests

- core `stream::trim_tests` (xlen, xdel, xtrim);
- server `streams_api::tests` through `rpc::call`: lifecycle, namespace
  isolation, BUSYGROUP/NOGROUP, a blocking read woken by `xadd`, limits;
- Playwright `tests/api/topics-http.spec.ts` over REST.
