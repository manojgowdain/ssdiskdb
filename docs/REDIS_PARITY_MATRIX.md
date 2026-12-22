# Redis Compatibility Matrix

Compares SSDiskDB 0.5's Redis listener with Redis OSS 7.x. Status comes from the
code (`legacy/node-0.x/core/resp/commands.ts` and `legacy/node-0.x/core/resp/collections.ts`; the
exported `SUPPORTED_COMMANDS`, 170 commands, is the source of truth), the tests
(`legacy/node-0.x/tests/redis-compat.test.js`, `legacy/node-0.x/tests/resp.test.js`,
`legacy/node-0.x/tests/redis-client.test.js`) and manual runs against a running server with
real client libraries (December 2026). It is not a differential test against a
Redis server. The published reference is <https://ssdiskdb.js.org/resp/>.

- **Supported**: implemented with Redis reply shapes for the listed options.
- **Partial**: implemented with named differences.
- **Unsupported**: answers `ERR unknown command` and is counted in
  `stats().unsupportedCommands` and `ssdiskdb_resp_unsupported_commands_total`.

## Protocol and connection

| Area | Status | Notes |
|---|---|---|
| RESP2 | Supported | Arrays of bulk strings, inline commands, binary-safe values. |
| RESP3 | Supported | `HELLO 3`: maps, sets, doubles, nulls, push messages. |
| Handshake | Supported | `HELLO [2\|3] [AUTH u p] [SETNAME n]` (reports `ssdiskdb`, version 7.0.0), `CLIENT SETINFO/SETNAME/GETNAME/ID/INFO/LIST/NO-EVICT/NO-TOUCH`, `INFO`, `COMMAND COUNT/LIST` (`INFO` nil, `DOCS` empty), `CONFIG GET` (databases, maxmemory, maxmemory-policy only). |
| Sign-in | Supported | Server ID + API key -> that server ID's namespace (same keys as HTTP/gRPC/native clients). `default` + listener password, or no password on loopback -> main keyspace. Wrong key -> `WRONGPASS`. Blocked/removed server IDs are re-checked once a second -> `NOAUTH`. No ACL users. |
| TLS | Supported | `--resp-key/--resp-cert`, mutual TLS with `--resp-ca`, TLS 1.2+. Non-loopback bind requires password and TLS. |
| Databases | Partial | `SELECT 0` only. |
| Background service | Supported | `ssdiskdb service install` opens 6379 (6380 if taken) with a generated password; `ssdiskdb service url`; `--no-redis`. |
| Limits | Partial | Max 1,048,576 arguments per command, 16 MiB per argument/request, 64 KiB inline, pipelines throttled (not refused) above 1,024 queued, subscribers >32 MiB behind disconnected. |

## Clients (manually tested against a running server)

| Client | Status | Notes |
|---|---|---|
| node-redis 6.4.0 (RESP3), 5.12.5 (RESP2) | Works | All data types, TTL, scanIterator, MULTI/WATCH, Pub/Sub, blocking pops, streams, server-ID sign-in, TLS. |
| ioredis 6.2.0 | Works | Pipelines, MULTI/WATCH, scanStream, getBuffer, Pub/Sub, streams, blocking pops. |
| redis-py 8.2.1 (protocol 2 and 3, sync and asyncio) | Works | WATCH pipelines, transaction(), scan_iter/hscan_iter, blpop, xread block, json().set/get, Pub/Sub, geo, HLL. `Lock` fails (EVALSHA); `json().numincrby` fails. |
| connect-redis 9 + express-session | Works | set/get/touch/length/all/destroy. |
| BullMQ 6.7.14 | Does not work | Needs EVAL. |
| go-redis, Jedis, Lettuce, StackExchange.Redis, redis-cli | Untested | |

## Command families

| Family | Status | Commands and notes |
|---|---|---|
| Connection/server | Supported | `PING ECHO AUTH HELLO CLIENT SELECT INFO COMMAND CONFIG TIME DBSIZE FLUSHDB FLUSHALL QUIT RESET`. FLUSHALL with the listener password erases every namespace. |
| Keys | Partial | `DEL UNLINK EXISTS TOUCH TYPE RENAME RENAMENX COPY KEYS SCAN RANDOMKEY EXPIRE PEXPIRE EXPIREAT PEXPIREAT (NX XX GT LT) TTL PTTL EXPIRETIME PEXPIRETIME PERSIST`. Globs: `*` and `?` only. A name can hold several types; DEL/RENAME/EXPIRE act on all; SCAN returns the name once per type; TYPE names `geo`, `pf`, `json` differ from Redis. No `OBJECT DUMP RESTORE SORT MOVE SWAPDB`. |
| Strings | Supported | `GET SET(NX XX GET EX PX EXAT PXAT KEEPTTL) SETNX SETEX PSETEX GETSET GETDEL GETEX MGET MSET MSETNX APPEND STRLEN GETRANGE SETRANGE INCR DECR INCRBY DECRBY INCRBYFLOAT`. Integers limited to ±(2^53-1). |
| Bitmaps | Partial | `SETBIT GETBIT BITCOUNT(BYTE BIT) BITOP`. No `BITPOS BITFIELD`. |
| Hashes | Supported | `HSET HMSET HSETNX HGET HMGET HGETALL HKEYS HVALS HLEN HEXISTS HSTRLEN HDEL HINCRBY HINCRBYFLOAT HRANDFIELD HSCAN`. HSCAN returns everything in one reply. No field-TTL commands. |
| Lists | Supported | `LPUSH RPUSH LPUSHX RPUSHX LPOP RPOP(count) LRANGE LINDEX LLEN LSET LTRIM LREM LINSERT LPOS LMOVE RPOPLPUSH BLPOP BRPOP BLMOVE BRPOPLPUSH`. No `LMPOP BLMPOP`. |
| Sets | Supported | `SADD SREM SMEMBERS SISMEMBER SMISMEMBER SCARD SPOP SRANDMEMBER SMOVE SINTER SUNION SDIFF *STORE SINTERCARD SSCAN`. SSCAN returns everything in one reply. |
| Sorted sets | Partial | `ZADD(NX XX GT LT CH INCR) ZINCRBY ZSCORE ZMSCORE ZRANK ZREVRANK ZCARD ZCOUNT ZLEXCOUNT ZRANGE(BYSCORE REV LIMIT WITHSCORES) ZREVRANGE ZRANGEBYSCORE ZREVRANGEBYSCORE ZRANGEBYLEX ZREM ZREMRANGEBYRANK ZREMRANGEBYSCORE ZREMRANGEBYLEX ZPOPMIN ZPOPMAX BZPOPMIN BZPOPMAX ZRANDMEMBER ZUNION ZINTER ZDIFF *STORE ZSCAN`. No `ZRANGE BYLEX`, `ZREVRANGEBYLEX ZRANGESTORE ZINTERCARD ZMPOP`; scores must be finite. |
| Streams | Partial | `XADD(NOMKSTREAM MAXLEN MINID) XLEN XRANGE XREVRANGE XDEL XTRIM XREAD(COUNT BLOCK, $)`. No consumer groups, `XINFO`, `XSETID`. |
| HyperLogLog | Partial | `PFADD PFCOUNT PFMERGE`; counts are exact and storage grows with distinct elements. |
| Geo | Partial | `GEOADD GEOPOS GEODIST GEOSEARCH(FROMMEMBER FROMLONLAT BYRADIUS BYBOX ASC DESC COUNT WITHCOORD WITHDIST)`. Exact distance formula (differs from Redis in the 4th decimal in km). No `GEORADIUS* GEOHASH GEOSEARCHSTORE`. |
| JSON | Partial | `JSON.SET(NX XX) JSON.GET JSON.DEL`. No other RedisJSON commands. |
| Transactions | Supported (with differences) | `MULTI EXEC DISCARD WATCH UNWATCH`. EXEC runs with no other Redis connection's commands in between; HTTP/gRPC/native writes can interleave. WATCH compares a content+expiry fingerprint (same-value rewrites and ABA changes do not abort). |
| Pub/Sub | Supported | `PUBLISH SUBSCRIBE PSUBSCRIBE UNSUBSCRIBE PUNSUBSCRIBE PUBSUB CHANNELS/NUMSUB`. Channels are per namespace; UTF-8 only. No `PUBSUB NUMPAT`, sharded Pub/Sub. |
| Scripting, modules, cluster, replication, ACL | Unsupported | |

## Storage and operations

| Capability | Status |
|---|---|
| Persistence | LevelDB; durability configurable (`async` / `sync`). Not RDB/AOF. |
| Backups | Native snapshot backups, encryption, verification, scheduled retention. |
| Data import from Redis | `ssdiskdb migrate redis` (+ `verify`, `commands`); strings, hashes, lists, sets, sorted sets. Target may be `redis://<server-id>:<api-key>@…`. |
| Replication / HA / cluster | Unsupported (design: DISTRIBUTED_ARCHITECTURE.md). |
