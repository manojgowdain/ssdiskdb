# SSDiskDB after 1.0: all-in-one, cluster, backups

**Date:** 2026-12-19 · **Status:** agreed direction, designs per module still
to be detailed · **Phases:** 12 (all-in-one modules), 15 (cluster), 16
(backups 2.0), 17 (CLI 2.0) · **Order:** after 1.0 is released and after
Phase 13.

## 1. Goal

One install of SSDiskDB on an EC2 instance or a VPS, and an app needs
nothing else:

| Instead of | SSDiskDB gives |
|---|---|
| Redis | cache, data types, TTL, rate limits, Redis protocol (already, 1.0) |
| Kafka | durable event streams with consumer groups, offsets, replay, retention |
| NATS | live pub/sub with wildcard subjects and request/reply |
| BullMQ / Sidekiq / Celery broker | job queues: delay, priority, retries, dead letters, cron jobs |
| Redlock / etcd / ZooKeeper locks | leases with fencing tokens, semaphores, leader election |
| a second machine for "HA" Redis | a 3- or 5-node cluster that fails over on its own |
| hand-written backup scripts | scheduled, verified, encrypted backups to S3/R2 with point-in-time restore |

Simple stays a rule: one binary, one config file, sensible defaults, the
same API on one node and on a cluster.

Non-goals for now: Kafka-cluster scale throughput, sharding data across
machines (one machine's disk holds the whole dataset), multi-region writes.

## 2. All-in-one modules (Phase 12)

All modules use **new storage prefixes only**; existing prefixes never
change. Each is reachable from every SDK (Node, Python, Go, Rust), from gRPC
and REST, and, where Redis has a matching command, over RESP.

### 2.1 Pub/Sub
- Subjects with NATS-style wildcards: `orders.*` (one level), `orders.>`
  (all levels). Redis `SUBSCRIBE`/`PSUBSCRIBE`/`PUBLISH` map onto it.
- Delivery: gRPC server stream, SSE for browsers, RESP push messages.
- Request/reply: `request(subject, data, timeout)` with an inbox subject.
- At-most-once and not stored. Durable delivery is what streams are for.

### 2.2 Blocking operations
`BLPOP`, `BRPOP`, `BLMOVE`, `BZPOPMIN/MAX`, `XREAD BLOCK`. One waiter
registry in the engine, woken by the write that makes the data available.
Timeouts in milliseconds; a closed connection cancels its waits.

### 2.3 Stream consumer groups (Kafka-style)
`XGROUP`, `XREADGROUP`, `XACK`, `XPENDING`, `XCLAIM`, `XAUTOCLAIM`, plus
retention by count (`MAXLEN`), by id (`MINID`) and by age. On top, an
SDK "topic" helper: `db.stream("orders").group("billing").consume(fn)`
with at-least-once delivery, automatic ack after `fn` succeeds, replay from
an offset or a time.

### 2.4 Job queues (BullMQ-style, native API)
`add(data, {delay, priority, attempts, backoff, jobId, repeat})`,
workers with `process(fn, {concurrency})`, visibility timeout, `ack`,
`fail`, retries with fixed or exponential backoff, dead-letter queue,
repeating jobs (cron), job progress and results, duplicate prevention by
`jobId`, per-queue rate limit (reuses the GCRA rate limiter), pause/resume,
dashboard Queues page. BullMQ's own library is **not** supported unchanged:
it needs Redis Lua scripting (`EVAL`), which is a separate, later decision.

### 2.5 Locks and coordination
`lock(name, {ttl})` returns a lease with a **fencing token** that always
increases; `renew`, `release`; SDK `withLock(name, fn)` renews in the
background. Also semaphores (N holders), read/write locks and
`electLeader(group)` for "only one worker runs the cron job".

### 2.6 Keyspace events
Redis-style `__keyspace@…__` / `__keyevent@…__` notifications, delivered as
pub/sub subjects; configurable per event class like
`notify-keyspace-events`.

### 2.7 Atomic transactions
`MULTI`/`EXEC` executes as one atomic batch, `WATCH` aborts `EXEC` when a
watched key changed. (In 1.0, step 6.17 keeps today's per-connection,
non-atomic behaviour.)

## 3. Cluster (Phase 15)

### 3.1 Why not a dedicated load-balancer node

The first idea was: an odd number of machines, one acts as the load
balancer, the rest are read/write replicas. Problems with that:

- the load-balancer node is a **single point of failure**: when it dies,
  the whole database is unreachable, even though the data nodes are fine;
- it stores no data, so one machine of three is spent on routing only;
- every request takes an extra network hop;
- "the rest read and write" means two nodes can accept different writes to
  the same key at the same time; someone has to decide which one wins.

### 3.2 Design: Raft, every node equal

- **3 or 5 nodes, all equal.** Raft (Rust crate `openraft`) elects one
  **leader** automatically. The leader orders all writes; followers copy
  them. A write is acknowledged once a **majority** stored it, so an
  acknowledged write is never lost when one node dies.
- **Why odd numbers:** a majority is needed to accept writes.
  3 nodes survive 1 failure, 5 survive 2. A 4th node adds no failure
  tolerance (majority of 4 is 3), so the CLI warns on even counts.
  Two nodes are worse than one for availability: losing either stops writes.
- **Any node is an entry point.** Apps may connect to any node over any
  protocol. A follower forwards writes to the leader (one internal hop) and
  answers reads itself. No separate load balancer is needed; if a user wants
  one (cloud LB, HAProxy, DNS), every node is a valid backend and
  `/health?role=leader` lets it pick the leader.
- **Failover:** when the leader dies, the others elect a new one in about
  1–2 seconds. Writes pause during that time; SDKs retry. A node cut off on
  the minority side refuses writes, so there is never split brain.
- **Learners:** extra read-only nodes that copy data but do not vote (for
  more read capacity or a copy in another region without slowing writes).

### 3.3 The operation log

Every write becomes a log entry with **all inputs resolved by the
leader**: current time (TTL, stream ids), random choices (`SPOP`,
`SRANDMEMBER`), generated ids. Applying the same log to an empty folder
gives the same data, byte for byte. This log is also what Phase 16 ships
to S3 for point-in-time restore, and single-node installs write it too.

Background work that changes data runs on the leader only and goes through
the log: TTL expiry, queue visibility timeouts, lock expiry, scheduled
backups. Each node's cache is updated as entries are applied.

### 3.4 Reads

| Mode | Where | Guarantee |
|---|---|---|
| `strong` (default) | any node, after confirming the leader's commit index (ReadIndex) | sees every acknowledged write |
| `replica` | any node, local | may be behind by milliseconds; fastest |
| `leader` | leader only | same as strong, simpler path |

Set per client (`readFrom`) or per call.

### 3.5 Clients

- URI with several hosts:
  `ssdiskdb://<api-key>@vps1,vps2,vps3/<server-id>`. SDKs fetch the
  topology, send writes to the leader, spread reads, and follow leader
  changes.
- Redis clients: connect to any node, or use **Redis Sentinel mode**:
  every node answers `SENTINEL get-master-addr-by-name`, so ioredis,
  redis-py and go-redis find the leader with their built-in failover.

### 3.6 Operating it

```
ssdiskdb cluster init                         # on vps1, prints a join token
ssdiskdb cluster join vps1:8973 --token …     # on vps2 and vps3
ssdiskdb cluster status                       # roles, term, lag, health
ssdiskdb cluster remove vps3
```

A new node joins as a learner, receives a snapshot (the `SSDBBAK1` backup
stream), catches up from the log, then becomes a voter. A running single
node becomes a cluster without downtime. Rolling upgrades: one node at a
time.

- **Port 8973** for node-to-node traffic, **mTLS** between nodes, a join
  token to add a node.
- Metrics: role, term, commit index, replication lag, elections.

### 3.7 One dashboard for the whole cluster

Nobody should open five dashboards. Any one dashboard manages the whole
cluster:

- The dashboard still talks only to the engine on its own machine, over
  the local admin API (J-8 holds). That engine relays cluster-wide admin
  calls to the other nodes over the node channel (port 8973, mTLS). So one
  dashboard sees every node: role, health, lag, disk, memory, metrics, and
  can run admin actions on any node (compact, backup, logs, remove).
- **Cluster page:** a node list and a live map of who is leader, each
  node's lag and health, recent elections and failovers.
- **"Add node" button:** shows a join token and the exact command or
  Docker line for the new machine; or, given the address of a fresh node
  that is already running, the engine contacts it and joins it. Also
  "remove node", "make learner / voter", "transfer leadership".
- The dashboard is optional per node: run it on one node (or two, for
  redundancy) with `SSDISKDB_DASHBOARD=off` on the rest. If its node dies,
  the dashboard on any other node shows the same cluster.
- Dashboard accounts are cluster-wide: they are stored in the replicated
  data, so a login works on any node's dashboard. (`dashboard.sqlite`
  keeps sessions and local settings.)

### 3.8 Automatic discovery: nodes find each other

Five containers started together should form a cluster on their own:

```yaml
# docker-compose.yml (sketch)
x-node: &node
  image: ssdiskdb/ssdiskdb:1
  environment:
    SSDISKDB_CLUSTER_TOKEN: ${CLUSTER_TOKEN}
    SSDISKDB_CLUSTER_PEERS: node1,node2,node3,node4,node5
    SSDISKDB_CLUSTER_EXPECT: 5          # wait for 5, then elect a leader
    SSDISKDB_DASHBOARD: "off"
services:
  node1: { <<: *node, environment: { SSDISKDB_DASHBOARD: "on", … }, ports: ["8970:8970"] }
  node2: *node
  node3: *node
  node4: *node
  node5: *node
```

Ways to find peers, in order of preference:
1. **A list of peers** (`SSDISKDB_CLUSTER_PEERS` or `cluster.peers` in
   the config file): host names or IPs. Works on VPSs and in Docker Compose.
2. **DNS:** one name that resolves to all nodes (Docker Compose service
   name with replicas, Kubernetes headless service, Docker Swarm
   `tasks.<service>`).
3. **Join one node:** `cluster join <any-node>`; that node tells the
   newcomer about the rest.
4. Later: cloud tags (AWS EC2 tag discovery) and mDNS on a local network.

**Bootstrap rule (like Consul's `bootstrap_expect`):** a fresh node waits
until it can reach `EXPECT` nodes with the same token, then the nodes agree
on one founder (lowest node id) that creates the cluster and adds the
others. A node that already belongs to a cluster never bootstraps again, so
restarts and rescheduled containers rejoin safely. Each node keeps a stable
node id in its data folder (Docker volume), not tied to its IP.

A single install (no cluster settings) runs exactly as in 1.0.

### 3.9 Later, not in Phase 15
Sharding (several Raft groups, hash slots) when data outgrows one disk;
the Redis Cluster protocol; Lua scripting.

## 4. Backups 2.0 (Phase 16)

Already done (0.5, and Rust steps 5.34–5.39): `SSDBBAK1` backups with
gzip and AES-256-GCM, a schedule, retention by count, last-run state, and
S3/R2 upload, list, download and delete.

New:

1. **Destination presets** for S3, Cloudflare R2, Backblaze B2, Wasabi,
   MinIO and GCS (S3 interop), several destinations at once, and a "test
   connection" button and command.
2. **Retention by age:** keep for example 24 hourly, 7 daily, 4 weekly,
   12 monthly, instead of only "keep N".
3. **Encrypted by default** when the destination is remote; the key lives
   in a key file (see 13.3), never in the bucket.
4. **Verification:** after each upload the file is read back and checked;
   a scheduled **restore drill** restores the latest backup into a
   temporary folder and compares counts. Failures alert by webhook (Slack,
   Discord, email gateway) and show in the dashboard; metric
   `ssdiskdb_backup_last_success_timestamp`.
5. **Large data:** multipart streaming upload with no temporary file,
   resume after a dropped connection, bandwidth limit.
6. **Continuous log shipping:** the operation log (3.3) is uploaded in
   segments every few seconds.
7. **Point-in-time restore:** `ssdiskdb restore --from r2://bucket/app
   --at "2026-12-19T10:00:00Z"` = latest full backup before that time +
   log segments up to it.
8. **Cluster-aware:** one node is chosen to upload, preferably a follower so
   the leader is not slowed; a restore can bootstrap a new cluster.

## 5. Order and dependencies

```
1.0 release (phases 6–11, 14)
  └─ Phase 12 all-in-one modules (2.1 → 2.7)
  └─ Phase 13 security (hashed keys, scopes, encrypted secrets …)
       └─ Phase 15 cluster (operation log first)
            └─ Phase 16 backups 2.0 (16.1–16.5 need nothing from 15;
                                     16.6–16.8 need the operation log)
            └─ Phase 17 CLI 2.0 (its module commands follow 12, its
                                 cluster commands follow 15)
```

## 6. CLI 2.0 (Phase 17)

The 1.0 Go CLI (Phase 9) covers today's commands. CLI 2.0 makes it the
complete tool: everything the dashboard can do, the CLI can do, scriptable.

- **Contexts**, like `kubectl`: `ssdiskdb context add prod --ssh
  ubuntu@vps1`, `context use prod`. Admin commands reach a remote machine's
  local admin API through an SSH tunnel, so the admin API never listens on
  the network (J-8 holds). Data commands use the normal API key and URI.
- **Cluster:** `cluster init|join|status|nodes|remove|promote|demote|
  transfer-leader|health`; `node logs|metrics|compact|restart <node>`.
- **Modules:** `queue list|add|stats|retry|purge|dlq`, `stream info|
  groups|pending|tail`, `pubsub pub|sub`, `lock list|release`,
  `keys scan|get|set|del|ttl`, `rate-limit` stats.
- **Backups:** `backup now|list|verify|restore --at|destinations|test`.
- **Accounts and keys:** API keys, scopes, dashboard users.
- **Interactive shell:** `ssdiskdb shell`, a REPL with auto-complete for
  commands, key names and node names, history, and Redis-style commands
  (like `redis-cli`, but for every protocol and module).
- **Live view:** `ssdiskdb top`, a terminal dashboard: ops/s, latency
  percentiles, cache hit rate, memory, disk, per-node roles and lag.
- **`ssdiskdb doctor`:** checks ports, TLS certificates, clock skew,
  disk space, backup freshness, cluster health and versions, and says what
  to fix.
- **For scripts:** `--output table|json|yaml`, stable exit codes,
  `--yes` for confirmations, shell completion for bash, zsh, fish and
  PowerShell.
- **Setup helpers:** `ssdiskdb compose --nodes 5` writes a ready
  `docker-compose.yml`; `ssdiskdb cluster plan` explains failure tolerance
  for a node count.

Open decisions for the owner, before the matching phase starts:
- Lua scripting (`EVAL`), which would also let BullMQ's own library run.
- Whether pub/sub and blocking operations should move into 1.0.
