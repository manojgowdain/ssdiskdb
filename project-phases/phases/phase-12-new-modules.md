# Phase 12: All-in-one modules (1.1+, 9 steps, each a spec first)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).
> Direction: [all-in-one, cluster, backups](../../docs/superpowers/specs/2026-12-19-all-in-one-cluster-backups.md)
> section 2. Goal: one server replaces Redis, Kafka, NATS, BullMQ and lock services.

- [ ] **12.1 Pub/Sub.** Subjects with `*` and `>` wildcards, RESP
  `SUBSCRIBE`/`PSUBSCRIBE`/`PUBLISH`, gRPC stream, SSE, request/reply.
- [ ] **12.2 Blocking operations.** `BLPOP`, `BRPOP`, `BLMOVE`,
  `BZPOPMIN/MAX`, `XREAD BLOCK`, with timeouts and cancel on disconnect.
- [ ] **12.3 Stream consumer groups.** `XGROUP`, `XREADGROUP`, `XACK`,
  `XPENDING`, `XCLAIM`, `XAUTOCLAIM`; retention by count, id and age.
- [ ] **12.4 Event topics (Kafka-style).** SDK helper on streams: consume
  with a group, auto-ack, replay from an offset or a time.
- [ ] **12.5 Job queues (BullMQ-style).** Delay, priority, attempts and
  backoff, visibility timeout, ack/fail, dead letters, cron jobs, progress,
  results, `jobId` dedupe, per-queue rate limit, pause/resume.
- [ ] **12.6 Locks and coordination.** Leases with fencing tokens, renew,
  `withLock`, semaphores, read/write locks, leader election.
- [ ] **12.7 Keyspace events.** Redis-style notifications as pub/sub
  subjects, configurable like `notify-keyspace-events`.
- [ ] **12.8 Atomic MULTI/EXEC and WATCH.** One atomic batch; `WATCH`
  aborts `EXEC` on change.
- [ ] **12.9 SDKs and dashboard.** Queue, topic, lock and pub/sub helpers in
  the Node, Python, Go and Rust SDKs; dashboard pages for Queues, Streams
  and Locks.

Each one: write a design in `docs/superpowers/specs/`, then split it into
30-minute steps here. Only new storage prefixes are allowed; existing ones
never change.
