# Distributed Architecture Proposal

Status: **design only**. Nothing here is implemented. SSDiskDB 0.5 is a
single-node database.

## Goals and non-goals

Goals: read replicas, recovery of a replica from a snapshot plus a change
stream, replication monitoring, operator-driven failover, and later
hash-based sharding. Non-goals for the first version: multi-primary writes,
synchronous quorum commits, cross-shard transactions.

## 1. Replication log (prerequisite)

The LevelDB binding exposes neither sequence numbers nor the write-ahead log,
so SSDiskDB needs its own ordered change log:

- Every committed LevelDB batch (single writes are batches of one) also writes
  `rlog/<20-digit sequence>` holding the batch's operations, **in the same
  batch**. The sequence is a counter in memory, restored on open from the
  last `rlog/` key.
- Derived rows (`ttl/`, `zs:`) are not logged; replicas derive them.
- Expiry deletions by the TTL worker are logged like any delete, so replicas
  never expire keys on their own clocks.
- Retention: keep the log for a configured window (bytes or time); a replica
  further behind must re-snapshot.

This log also enables **incremental backups**: a full backup records its
sequence; an incremental backup stores `rlog/` entries after it.

Cost: roughly doubles bytes written per batch; must be measured before
enabling by default (it would be opt-in via `replication.role`).

## 2. Primary–replica replication

- A replica connects to the primary over gRPC (`Replicate(from_sequence)`
  server-streaming RPC) with a dedicated replication credential and mutual TLS.
- If `from_sequence` is still in the log, the primary streams entries from it;
  otherwise it answers `SNAPSHOT_REQUIRED`.
- Snapshot sync: the primary opens a LevelDB iterator (snapshot) and records
  the current sequence S, streams the backup format (`core/backup.ts`, same
  framing, optional compression), then streams the log from S. The replica
  loads into an empty folder and switches to streaming.
- Replicas apply entries as LevelDB batches with the same companion-row logic
  as restore, persist their applied sequence in the same batch, and are
  read-only for clients (the existing read-only mode).
- Asynchronous replication: the primary does not wait for replicas. Writes
  acknowledged by a primary that dies before replicas receive them can be lost.

## 3. Read replicas

Clients choose: `connect({ readFrom: "replica" })` sends read-only catalog
operations to replicas and writes to the primary. Reads from a replica are
eventually consistent; an option `minSequence` lets a client read its own
writes by waiting until the replica's applied sequence reaches the one the
primary returned for its write.

## 4. Monitoring

Per replica: applied sequence, lag in entries and milliseconds, connection
state, last snapshot time. Exposed in `info()`, `/metrics`
(`ssdiskdb_replication_lag_seconds`), and the dashboard.

## 5. Recovery

- Replica restart: resume from its persisted sequence.
- Replica too far behind or log gap: automatic re-snapshot.
- Primary restart: the log continues from the last persisted sequence.
- Divergence detection: the replica compares a rolling hash of applied entries
  with the primary's at the same sequence; on mismatch it re-snapshots.

## 6. Failover

First version is **operator-driven**: `ssdiskdb promote` on a replica stops
replication, records a new epoch, and leaves read-only mode; clients are
reconfigured (or follow a DNS name). Automatic failover needs a consensus or
lease service to avoid split brain and is deferred; when added it should use
an external coordinator rather than a home-grown election.

## 7. Sharding and cluster management (later)

- Hash slots (as in Redis Cluster: 16384 slots over the logical key name, with
  an optional `{hash tag}`) mapped to shard groups (one primary + replicas).
- A small cluster map (slot → shard, epoch) stored in each node's SQLite
  configuration and served to clients, which route operations themselves.
- Multi-key operations (`atomic`, `mset`, `rename`) only within one slot.
- Resharding: per-slot snapshot + log streaming to the new owner, then an
  epoch bump; clients receive `MOVED`-style redirects meanwhile.

## Risks and open questions

- Write amplification of the log; whether to log logical operations or
  physical batch contents (physical is simpler and deterministic).
- Clock independence: TTLs are absolute timestamps; replicas must not expire
  data themselves (handled by logging deletes).
- The per-key lock is process-local; replication does not change that, since
  only the primary accepts writes.
