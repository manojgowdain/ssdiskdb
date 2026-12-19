# Phase 15: Cluster (1.2+, 21 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).
> Design: [all-in-one, cluster, backups](../../docs/superpowers/specs/2026-12-19-all-in-one-cluster-backups.md)
> section 3. 3 or 5 equal nodes, Raft elects the leader, any node is an
> entry point, nodes find each other, one dashboard manages them all.

Before 15.1: detail the design in its own spec and split any step that is
over 30 minutes into `15.Na` steps.

**Core**

- [ ] **15.1 Operation log.** Every write becomes a log entry with time,
  random choices and ids resolved on the write path. Single-node installs
  write it too.
  **Check:** replaying the log of a differential run onto an empty folder
  gives a byte-identical dump.
- [ ] **15.2 Raft core.** `openraft` with log storage in LevelDB and the
  engine as the state machine; a stable node id in the data folder.
  **Check:** three in-process nodes elect a leader and apply 10,000 writes
  identically.
- [ ] **15.3 Node transport.** gRPC on port 8973, mTLS between nodes, join
  token.
  **Check:** three local processes form a cluster; a wrong token or
  certificate is refused.
- [ ] **15.4 Snapshots and catch-up.** Install a snapshot from the
  `SSDBBAK1` stream, then catch up from the log.
  **Check:** a node that was down for 100,000 writes rejoins and matches.
- [ ] **15.5 Membership.** Join as learner then promote, remove, transfer
  leadership; warning on an even node count.
  **Check:** grow 1 → 3 → 5 → 3 nodes while a load runs, no errors.

**Nodes find each other**

- [ ] **15.6 Discovery.** Peers from a list (`SSDISKDB_CLUSTER_PEERS`,
  `cluster.peers`), from DNS (Compose, Kubernetes headless service, Swarm
  `tasks.<service>`), or by joining any one node.
  **Check:** each method finds all peers in tests.
- [ ] **15.7 Automatic bootstrap.** `SSDISKDB_CLUSTER_EXPECT`: wait for N
  reachable nodes with the same token, the lowest node id founds the
  cluster; a node that already has a cluster never bootstraps again.
  **Check:** 5 containers started at once form exactly one cluster;
  restarting all of them in random order rejoins the same cluster.
- [ ] **15.8 Docker Compose and Kubernetes examples.** `examples/cluster/`
  with a 3- and a 5-node Compose file (dashboard on node 1 only) and a
  Kubernetes StatefulSet.
  **Check:** `docker compose up` gives a healthy 5-node cluster with no
  manual step.

**Serving traffic**

- [ ] **15.9 Write forwarding.** Followers forward writes to the leader on
  HTTP, REST, gRPC and RESP.
  **Check:** the conformance suite passes against a follower.
- [ ] **15.10 Read modes.** `strong` (ReadIndex), `replica`, `leader`, per
  client and per call.
  **Check:** a linearizability test passes in `strong` mode.
- [ ] **15.11 Leader-only background work.** TTL expiry, queue timeouts,
  lock expiry and backup schedules run on the leader and go through the log.
  **Check:** keys expire once, on every node, across a failover.
- [ ] **15.12 Live features across nodes.** Pub/sub, blocking operations and
  keyspace events work when publisher and subscriber are on different nodes.
  **Check:** a subscriber on node 3 gets every message published on node 1.
- [ ] **15.13 Cluster-aware SDKs.** Multi-host URI, topology discovery,
  leader routing, retry on leader change (Node, Python, Go, Rust).
  **Check:** each SDK's suite passes while the leader is killed every 10 s.
- [ ] **15.14 Redis Sentinel compatibility.** `SENTINEL
  get-master-addr-by-name` and friends on every node.
  **Check:** ioredis, redis-py and go-redis in Sentinel mode survive a
  leader kill.
- [ ] **15.15 Health and metrics.** `/health?role=leader|follower`, metrics
  for role, term, commit index, lag, elections.
  **Check:** HAProxy with the health check always routes to the leader.

**One dashboard for the whole cluster**

- [ ] **15.16 Cluster admin relay.** The local engine forwards admin calls
  for other nodes over the node channel; the dashboard still talks only to
  its local engine (J-8).
  **Check:** from node 1's admin API, read metrics of and compact node 4.
- [ ] **15.17 Dashboard Cluster page.** Node list, leader map, lag, health,
  elections, per-node metrics and actions; `SSDISKDB_DASHBOARD=on|off`.
  **Check:** one dashboard shows all 5 nodes and a failover within 5 s.
- [ ] **15.18 Add and remove nodes from the dashboard.** "Add node" shows a
  join token and the command or Docker line, or joins a running fresh node
  by address; remove, promote, demote, transfer leadership.
  **Check:** grow 3 → 5 nodes using only the dashboard.
- [ ] **15.19 Cluster-wide dashboard accounts.** Dashboard users stored in
  the replicated data, so a login works on any node's dashboard.
  **Check:** a user created on node 1 logs in on node 3's dashboard.

**Proving it**

- [ ] **15.20 Chaos tests and online upgrade.** Kill, pause, partition,
  disk full, clock jump with a linearizability checker; single node → 3
  nodes without downtime; rolling upgrade.
  **Check:** no acknowledged write lost and no split brain in 1,000 runs;
  a client load sees no failed request beyond retries.
- [ ] **15.21 Docs.** "Three VPS in 10 minutes" and "five containers"
  guides, sizing, why odd numbers, read modes, failure behaviour.
  **Check:** someone follows each guide on fresh machines.
