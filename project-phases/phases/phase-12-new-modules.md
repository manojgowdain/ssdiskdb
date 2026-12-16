# Phase 12: New modules (1.1+, 5 steps, each a spec first)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [ ] **12.1 Blocking list operations** (`blpop`, `brpop`, timeouts).
- [ ] **12.2 Queues** (enqueue, reserve with visibility timeout, ack, dead
  letter).
- [ ] **12.3 Distributed locks** (lease with a fencing token).
- [ ] **12.4 Keyspace events** (notifications over gRPC stream, SSE and
  RESP).
- [ ] **12.5 Stream consumer groups** (`xgroup`, `xreadgroup`, `xack`).

Each one: write a design in `docs/superpowers/specs/`, then split it into
30-minute steps here. Only new storage prefixes are allowed; existing ones
never change.
