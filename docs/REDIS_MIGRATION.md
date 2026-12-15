# Redis Migration Guide

SSDiskDB speaks the Redis protocol (RESP2 and RESP3, 170 commands), so most
Redis applications switch by changing their `redis://` URL. Whether **your**
application can depends on the commands it uses. The published, step-by-step
version of this guide is <https://ssdiskdb.js.org/guides/migrate-from-redis/>;
the command reference is <https://ssdiskdb.js.org/resp/> and the summary is
[REDIS_PARITY_MATRIX.md](REDIS_PARITY_MATRIX.md).

## 1. Inventory

```bash
npx ssdiskdb migrate commands --source redis://localhost:6379
```

Lists every command your Redis has served since its last restart (from
`INFO commandstats`) and marks the ones SSDiskDB does not implement. Also
record: Redis topology (cluster/replicas), Lua scripts and libraries built on
them (BullMQ, redis-py `Lock`), stream consumer groups, modules, databases
other than 0, and commands with more than 1,023 arguments.

## 2. Start SSDiskDB with a Redis port and a server ID

```bash
ssdiskdb service install        # Redis port 6379, or 6380 if taken; generated password
ssdiskdb service url            # redis://default:<password>@localhost:6379
ssdiskdb server add my-app      # prints the API key for this application
```

Or `npx ssdiskdb start --resp-port 6380` in a terminal.

```js
const client = createClient({ url: "redis://my-app:<api-key>@localhost:6380" });
```

The server ID's keys are the same ones the HTTP API, gRPC and native clients
see with that server ID. Remote listeners need `--resp-host`, a password and
TLS (`rediss://`). Run your test suite against SSDiskDB; `npx ssdiskdb info`
lists any unsupported command a client sent (`stats.unsupportedCommands`).

## 3. Copy and verify the data

```bash
npx ssdiskdb migrate redis --source redis://localhost:6379 --target redis://my-app:<api-key>@localhost:6380 --dry-run
npx ssdiskdb migrate redis --source redis://localhost:6379 --target redis://my-app:<api-key>@localhost:6380 --verify --report migration.json
```

| Concern | How the tool handles it |
| --- | --- |
| Types | string, hash, list, set, zset copied; every other type (streams, modules) reported per key as unsupported. |
| Namespace | A server ID in the target URL writes into that server ID's namespace; `default:<password>` into the main keyspace. |
| TTL | Absolute expiry preserved; keys that expire mid-migration counted as expired. |
| Binary values | Byte-exact. Binary keys/fields/members and infinite scores are reported as failed. |
| Duplicates | `--on-conflict skip` (default, listed), `overwrite`, or `fail`. |
| Batching | SCAN batches (`--batch`), 8 keys in parallel, progress per batch; `--match` to select keys. |
| Errors | Retries with backoff and reconnect (`--retries`); then reported per key. |
| Verification | Presence, type, full contents, expiry (within `--ttl-tolerance`). |
| Report | JSON with totals, per-type counts, unsupported, failed, skipped keys; passwords redacted. |

The source is read while it may change: freeze writes (or run a second pass with
`--on-conflict overwrite`) before cutover, then verify.

## 4. Cut over and roll back

1. Keep Redis authoritative until verification passes.
2. Switch the connection URL; watch error rates, latency (`/metrics`) and
   unsupported-command counters.
3. Rollback: point the client back at Redis. There is no SSDiskDB -> Redis
   migration tool; if you need one, export with `ssdiskdb export` (JSON Lines).

## 5. Optional: native clients

Redis code can stay. New code can use the HTTP API, gRPC or the Node.js, Python
and Go clients on the same keys, for JSON values, TTLs on hash fields and
conditional atomic batches.

## Not suitable when

- Redis Cluster, Sentinel, replicas or automatic failover are required.
- The application depends on Lua/Functions (including BullMQ), modules beyond
  `JSON.SET/GET/DEL`, ACL users, stream consumer groups or databases other than
  0, and cannot be changed.
- The application relies on `WRONGTYPE` errors, on `WATCH` aborting for writes
  that do not change a value, or on commands with more than 1,023 arguments.
  See the differences in REDIS_PARITY_MATRIX.md.
