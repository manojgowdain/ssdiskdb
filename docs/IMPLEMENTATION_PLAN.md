# Implementation Plan

> **Historical record (pre-0.5).** Several gaps listed here were closed in 0.5 (backups, atomic transactions, sorted-set index, cache policies, monitoring, Redis client support and migration). Current status: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md); plan: [PRODUCTION_ROADMAP.md](PRODUCTION_ROADMAP.md).

This plan is ordered to reduce correctness and security risk before adding more
commands. A phase is not complete merely because a method with a Redis-like
name exists; it needs the acceptance checks below.

## Phase 0 — Stabilize and state boundaries

- Keep the Redis parity matrix current and correct README claims.
- Secure the RESP listener: loopback default, external bind requires TLS and
  password, bounded parsing, ordered responses per connection.
- Make unsupported remote transaction and Pub/Sub operations fail explicitly.
- Add regression tests for security boundaries and unsupported transports.

**Exit:** build/typecheck/tests pass; no unauthenticated plaintext non-loopback
RESP configuration; documented surfaces agree with the code.

## Phase 1 — Storage and key semantics

- Specify typed key identity, expiration, type errors, and key-level operations.
- Repair type-aware DEL/EXISTS/TYPE/KEYS/DBSIZE/RENAME and expiration metadata.
- Define backward-compatible migration for existing String/hash/sorted-set
  records.
- Test reopen/restart, expiration, rename, and batch behavior.

**Exit:** one conformance suite validates key semantics across all supported
types, including stale TTL rows and failed batches.

## Phase 2 — Core data types and commands

- Implement String, Hash, List, Set, and Sorted Set semantics against the
  storage contract.
- Replace whole-collection rewrites with bounded/indexed structures where
  workload size requires it.
- Validate numeric parsing, wrong-type errors, inclusive/exclusive ranges,
  options, and return values.
- Add differential tests against Redis OSS 7.x.

**Exit:** each command marked supported in the matrix passes command-level
differential tests.

## Phase 3 — Transactions and messaging

- Make MULTI/EXEC/DISCARD and WATCH connection-scoped.
- Use ordered locks, version validation, and one atomic LevelDB batch.
- Add cancellation/error behavior and concurrency tests.
- Keep Pub/Sub local-only unless a cross-process transport is implemented.

**Exit:** transactions demonstrate no partial writes and deterministic
conflict behavior under concurrent tests; remote capabilities are tested on
their actual transports.

## Phase 4 — RESP interoperability

- Complete the protocol parser and command registry, including argument
  validation and exact RESP error/result forms.
- Add command coverage incrementally, with documented unsupported commands.
- Test common Redis client handshakes and behavior as well as `redis-cli`.
- Verify TLS/auth and connection shutdown under malformed and oversized input.

**Exit:** published compatibility profile backed by reference-server tests;
never market a small RESP subset as full Redis compatibility.

## Phase 5 — Advanced APIs

- Implement bounded bitfields, compact probabilistic HyperLogLog,
  geospatial indexing, complete Streams (including consumer groups), and
  JSON path semantics only if each has a defined product requirement.
- Keep Redis Stack/module compatibility out of scope unless separately planned.

**Exit:** each advanced feature has bounded storage, restart behavior,
conformance tests, and measured scaling limits.

## Phase 6 — Operations and production readiness

- Native TLS/auth hardening for all network services, secure credentials and
  sessions, rate limits, audit events, and security headers.
- Backup/restore, health/readiness, metrics export, and operational procedures.
- Repeatable benchmark and migration/cutover exercises.

**Exit:** reviewed threat model, tested restore procedure, supported deployment
model, and reproducible performance results.

## Out of scope without a separate project

Redis Cluster, Sentinel, multi-node replication/failover, Redis AOF/RDB
compatibility, ACL parity, Lua/Functions, Redis Stack modules, and multiple
official Redis SDKs.
