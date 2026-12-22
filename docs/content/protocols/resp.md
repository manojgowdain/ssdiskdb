---
title: "Redis Compatibility: Use Any Redis Client"
description: "Connect node-redis, ioredis, redis-py or any Redis client to SSDiskDB: sign-in, TLS, RESP2 and RESP3, all 170 commands, transactions, pub/sub and differences."
keywords: ["SSDiskDB Redis compatible","Redis alternative Node.js","node-redis SSDiskDB","ioredis SSDiskDB","redis-py SSDiskDB","RESP3 server","Redis commands supported by SSDiskDB","Redis WATCH MULTI EXEC","Redis pub/sub compatible database"]
slug: /resp/
sidebar_position: 4
---

SSDiskDB speaks the Redis protocol. A Redis library connects to it as it would to Redis, with a `redis://` address, and reads and writes SSDiskDB data. There is no second storage engine: every command becomes an SSDiskDB operation, so a key written by a Redis client is the same key the [HTTP API](/rest-api/), [gRPC](/grpc/) and the [Node.js](/sdks/nodejs/), [Python](/sdks/python/) and [Go](/sdks/go/) clients see.

This page describes the Redis listener in SSDiskDB 0.5: how to connect and sign in, every command it accepts, how it behaves, and where it differs from Redis.

## What works {#overview}

- **Any Redis library.** node-redis, ioredis and redis-py were tested against a running server (see [Libraries and frameworks](#libraries)). Other libraries that speak the Redis protocol should work for the commands on this page; test your application before switching.
- **RESP2 and RESP3.** Clients that send `HELLO 3` get RESP3 replies (maps, sets, doubles, nulls, push messages); the others get RESP2.
- **170 commands** across strings, counters, keys, hashes, lists, sets, sorted sets, streams, geospatial sets, bitmaps, HyperLogLog and JSON documents, plus `MULTI`/`EXEC`/`WATCH`, Pub/Sub and blocking commands. `COMMAND LIST` on a running server returns them.
- **Sign-in with a server ID and API key**, the same credentials the other SSDiskDB clients use, or with the listener's own password.
- **TLS** (`rediss://`), with optional client certificates.
- **On by default for the background service**: `ssdiskdb service install`, and the installers that run it, open a Redis port with a generated password.

What does not work: Lua scripts, consumer groups, cluster mode, replication, databases other than 0 and Redis modules other than the three `JSON.*` commands listed below. See [Not supported](#not-supported).

## Start the Redis listener {#start}

### With the background service {#service}

`ssdiskdb service install` runs SSDiskDB in the background (it is also what `curl -fsSL https://ssdiskdb.js.org/install.sh | bash` runs at the end). Unless you pass `--no-redis`, it opens a Redis port on 127.0.0.1:

- port **6379**, or **6380** if 6379 is already in use (choose another with `--resp-port <port>`);
- a **generated password**, kept in `~/.ssdiskdb/services/ssdiskdb.env` as `SSDISKDB_RESP_PASSWORD` and reused when you run `service install` again.

Print the address, password included:

```bash
ssdiskdb service url
```

It prints `redis://default:<password>@localhost:6379`. See [Run in the background](/guides/run-in-background/) for the service itself.

### With ssdiskdb start {#cli}

`ssdiskdb start` opens a Redis port only when you ask for one:

```bash
npx ssdiskdb start --resp-port 6379
```

| Option | Environment variable | Meaning |
| --- | --- | --- |
| `--resp-port <n>` | `SSDISKDB_RESP_PORT` | Port for Redis clients. Off unless set. |
| `--resp-host <address>` | `SSDISKDB_RESP_HOST` | Address to listen on. Default `127.0.0.1`. |
| `--resp-password <pw>` | `SSDISKDB_RESP_PASSWORD` | The listener password, for user `default`. Prefer the variable: a command line can be read by other users. |
| `--resp-key <file>`, `--resp-cert <file>` | `SSDISKDB_RESP_KEY`, `SSDISKDB_RESP_CERT` | PEM private key and certificate. Both turn on TLS. |
| `--resp-ca <file>` | `SSDISKDB_RESP_CA` | PEM CA certificate. Clients must then present a certificate signed by it (mutual TLS). |

If a Redis server already uses port 6379 on the same machine, give SSDiskDB another port. 8971 (dashboard and HTTP API) and 8972 (gRPC) are taken by SSDiskDB itself.

### Inside a Node.js process {#embedded}

An embedded database can open the same listener:

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
const address = await db.startRespServer({ host: "127.0.0.1", port: 6379, password: process.env.REDIS_PASSWORD });
console.log(address); // 127.0.0.1:6379
```

`startRespServer()` takes `host`, `port`, `password` and `tls: { key, cert, ca }`.

## Sign in {#sign-in}

A Redis connection can open one of two keyspaces.

| Username and password | Opens |
| --- | --- |
| A **server ID** and its **API key**: `redis://<server-id>:<api-key>@host:6379` | That server ID's namespace: exactly the keys the HTTP API, gRPC and the Node.js, Python and Go clients see when they use the same server ID. |
| `default` and the **listener password**: `redis://default:<password>@host:6379` | The main keyspace (the server's own keys, shown as "Local" in the dashboard). |
| No password, when the listener has none (loopback only) | The main keyspace. |

Create a server ID in the dashboard under [Allowed servers](/dashboard/#servers), or on the command line; the API key is printed once:

```bash
ssdiskdb server add my-app
```

```text
Successfully allowed server: my-app
Used API Key: ssdb_…
```

Then connect any Redis library with `redis://my-app:<api-key>@localhost:6379`. Clients send these credentials with `AUTH <username> <password>` or `HELLO 3 AUTH <username> <password>`; both are supported.

What the listener answers:

| Situation | Reply |
| --- | --- |
| A command before signing in, when the listener has a password | `NOAUTH Authentication required.` (`AUTH`, `HELLO`, `QUIT` and `RESET` are allowed; `PING` is not, as in Redis) |
| A wrong API key, an unknown server ID or a wrong password | `WRONGPASS invalid username-password pair or user is disabled.` This includes a wrong API key on a listener without a password: it is refused, not let into the main keyspace. |
| `AUTH <password>` on a listener without a password | `ERR AUTH called without any password configured for the default user`. Leave the password out of the URL. (`HELLO … AUTH default <anything>`, which node-redis sends, is accepted.) |
| The server ID is blocked or removed, or its API key is replaced, while the client is connected | The next command answers `NOAUTH Authentication required.` and Pub/Sub messages stop. Each connection re-checks its server ID at most once a second. A new connection with the old key gets `WRONGPASS`. |

Good to know:

- The listener password belongs to the user `default` (or no username). With any other username it is refused with `WRONGPASS`: a server ID signs in with its API key.
- In the main keyspace, a server ID's keys are stored under the name `client:<server-id>:<key>`. `KEYS`, `SCAN`, `DBSIZE` and `RANDOMKEY` there do not list them, but a command that names one, such as `GET client:my-app:user:1`, reads it.
- `FLUSHDB` and `FLUSHALL` erase the keyspace of the connection. Signed in with a server ID, that is the server ID's keys only. **Signed in with the listener password, it is the whole database, every server ID's keys included.**
- Failed sign-ins on the Redis port are not rate-limited. Keep the listener on loopback, or use TLS and a long password.

## TLS and remote access {#tls}

The listener binds to `127.0.0.1` by default. Listening on any other address (including `0.0.0.0` and `localhost` spelled as a name) requires both a password and TLS. Without them, `ssdiskdb start` stops with:

```text
Failed to start server: Non-loopback RESP listeners require both a password and TLS certificates
```

```bash
SSDISKDB_RESP_PASSWORD='a long random password' npx ssdiskdb start \
  --resp-port 6379 --resp-host 0.0.0.0 \
  --resp-key key.pem --resp-cert cert.pem
```

Clients then use `rediss://` (two s) and must trust the certificate. TLS 1.2 or newer is required, and a plain `redis://` connection to a TLS port is closed. With `--resp-ca`, clients must also present a certificate signed by that CA. See [TLS](/security/tls/) for creating certificates.

## Connect from your language {#connect}

Every example signs in as `my-app`, the server ID created with `ssdiskdb server add my-app`, using its API key: replace both with yours, or use `default` and the listener password for the main keyspace. Your exact Redis URL, with the real key and port, is on the dashboard's **Connect** page under *Redis libraries*. The Redis port is open when SSDiskDB runs as a service (`ssdiskdb service install`: port 6379, or 6380 if a Redis already uses 6379). With `ssdiskdb start` in a terminal it is off until you add `--resp-port 6379`. Read the URL from your configuration (for example a `REDIS_URL` environment variable) rather than writing the key into code.

### node-redis {#node-redis}

```js
import { createClient } from "redis";

const redis = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
redis.on("error", (err) => console.error(err));
await redis.connect();

await redis.set("user:1", "Ada", { EX: 3600 });
console.log(await redis.get("user:1")); // Ada
```

Tested with node-redis 6.4 (which uses RESP3 by default) and 5.12 (RESP2 by default). For TLS, use `rediss://` and pass `socket: { tls: true, ca }` when the certificate is self-signed.

### ioredis {#ioredis}

```js
import Redis from "ioredis";

const redis = new Redis("redis://my-app:<api-key>@localhost:6379");

await redis.set("user:1", "Ada", "EX", 3600);
console.log(await redis.get("user:1")); // Ada
```

Tested with ioredis 6.2.

### redis-py {#redis-py}

```python
import redis

r = redis.Redis.from_url("redis://my-app:<api-key>@localhost:6379", decode_responses=True)

r.set("user:1", "Ada", ex=3600)
print(r.get("user:1"))  # Ada
```

With asyncio:

```python
import asyncio
import redis.asyncio as redis

async def main():
    r = redis.Redis.from_url("redis://my-app:<api-key>@localhost:6379", decode_responses=True)
    await r.set("user:1", "Ada", ex=3600)
    print(await r.get("user:1"))  # Ada
    await r.aclose()

asyncio.run(main())
```

Tested with redis-py 8.2.1, with `protocol=2` (the default) and `protocol=3`.

### go-redis {#go-redis}

```go
package main

import (
	"context"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

func main() {
	ctx := context.Background()
	opt, err := redis.ParseURL("redis://my-app:<api-key>@localhost:6379")
	if err != nil {
		panic(err)
	}
	rdb := redis.NewClient(opt)
	if err := rdb.Set(ctx, "user:1", "Ada", time.Hour).Err(); err != nil {
		panic(err)
	}
	fmt.Println(rdb.Get(ctx, "user:1").Val()) // Ada
}
```

Tested with go-redis v9.24.1 (its default `HELLO 3` handshake and `CLIENT SETINFO` are supported).

### Java: Jedis and Lettuce (not tested) {#java}

```java
// Jedis
import redis.clients.jedis.JedisPooled;
import java.net.URI;

JedisPooled jedis = new JedisPooled(URI.create("redis://my-app:<api-key>@localhost:6379"));
jedis.setex("user:1", 3600, "Ada");
System.out.println(jedis.get("user:1"));
```

```java
// Lettuce
import io.lettuce.core.RedisClient;
import io.lettuce.core.api.sync.RedisCommands;

RedisClient client = RedisClient.create("redis://my-app:<api-key>@localhost:6379");
RedisCommands<String, String> redis = client.connect().sync();
redis.setex("user:1", 3600, "Ada");
System.out.println(redis.get("user:1"));
```

Neither has been tested against SSDiskDB.

### .NET: StackExchange.Redis (not tested) {#dotnet}

```csharp
using StackExchange.Redis;

var redis = ConnectionMultiplexer.Connect("localhost:6379,user=<server-id>,password=<api-key>");
var db = redis.GetDatabase();
db.StringSet("user:1", "Ada", TimeSpan.FromHours(1));
Console.WriteLine(db.StringGet("user:1"));
```

Not tested against SSDiskDB. If the library sends administrative commands that SSDiskDB lacks (such as `CLUSTER`), they answer `ERR unknown command` and show up in the [unsupported-command counts](#unsupported).

### redis-cli {#redis-cli}

```bash
redis-cli -u "redis://my-app:<api-key>@localhost:6379" set user:1 Ada EX 3600
redis-cli -u "redis://my-app:<api-key>@localhost:6379" get user:1
```

For TLS: `redis-cli --tls --cacert cert.pem -u "rediss://…"`. redis-cli was not part of these tests. The listener also accepts inline commands, so `PING` typed into `nc localhost 6379` answers `+PONG`.

## Libraries and frameworks {#libraries}

Tested against a running SSDiskDB 0.5 server:

| Library | Version | Result |
| --- | --- | --- |
| node-redis | 6.4.0, 5.12.5 | Works: strings, binary values, hashes, lists, sets, sorted sets, TTLs, `scanIterator`, `MULTI`, `WATCH`, Pub/Sub, blocking pops, streams, server-ID sign-in, TLS. |
| ioredis | 6.2.0 | Works: strings, `getBuffer`, hashes, pipelines, `MULTI`, `WATCH`, `scanStream`, sorted sets, blocking pops, streams, Pub/Sub. |
| redis-py | 8.2.1 | Works with `protocol=2` and `protocol=3`: strings, binary values, hashes, sets, sorted sets, `scan_iter`, `hscan_iter`, `WATCH` pipelines and `transaction()`, `blpop`, streams (including `xread(block=…)`), `json().set`/`get`, Pub/Sub, geo, HyperLogLog, and the asyncio client. |
| connect-redis 9 with express-session | 9.0.0 | Works (with node-redis 6): set, get, touch, length, all, destroy. |
| BullMQ | 6.7.14 | **Does not work.** Adding a job fails with `ERR unknown command 'eval'`: BullMQ runs Lua scripts. |
| redis-py `Lock` | 8.2.1 | **Does not work.** It fails with `unknown command 'EVALSHA'`. |
| go-redis | v9.24.1 | Works: server-ID sign-in, strings with TTLs, hashes, lists, sorted sets with scores, pipelines, `TxPipelined`, `Watch`, Pub/Sub, `SCAN`. |
| Jedis, Lettuce, StackExchange.Redis, redis-cli | | Not tested. |

Libraries built on Lua scripts (`EVAL`, `EVALSHA`, `FUNCTION`), such as job queues and lock helpers, fail the same way. redis-py's `json()` helpers other than `set`, `get` and `delete` (for example `numincrby`) need `JSON.*` commands that do not exist.

## Commands {#commands}

These are all 170 commands the listener accepts, taken from the server's command table. Anything else answers `ERR unknown command '<name>'`. A running server lists them:

```bash
redis-cli -u "redis://my-app:<api-key>@localhost:6379" COMMAND LIST
```

Each family links to its page in the [API reference](/api/), which shows every operation with its Redis equivalent and the HTTP, gRPC and SDK forms.

### Connection and server {#cmd-server}

[API: server](/api/server/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `PING [message]` | In RESP2 while subscribed, answers `["pong", message]`. |
| `ECHO message` | |
| `AUTH [username] password` | See [Sign in](#sign-in). |
| `HELLO [2\|3] [AUTH username password] [SETNAME name]` | Answers `server: ssdiskdb`, `version: 7.0.0`, `proto`, `id`, `mode: standalone`, `role: master`, `modules: []`. Other protocol versions: `NOPROTO`. |
| `CLIENT SETINFO LIB-NAME\|LIB-VER value`, `SETNAME`, `GETNAME`, `ID`, `INFO`, `LIST`, `NO-EVICT`, `NO-TOUCH` | `LIST` shows only the calling connection. `NO-EVICT` and `NO-TOUCH` are accepted and do nothing. Other subcommands (`KILL`, `TRACKING`, `PAUSE`, …) answer `ERR CLIENT <sub> is not supported`. |
| `SELECT 0` | Any other index answers `ERR DB index is out of range`. |
| `INFO [section]` | Sections `Server` and `Persistence`; `Keyspace` with `INFO keyspace`, `INFO all` or `INFO everything`. Reports `redis_version:7.0.0`; `expires` and `avg_ttl` in `Keyspace` are always 0. |
| `COMMAND COUNT`, `COMMAND LIST`, `COMMAND INFO`, `COMMAND DOCS` | `COUNT` and `LIST` are real. `INFO` answers nil for each name, `DOCS` an empty map, and `COMMAND` alone an empty array. |
| `CONFIG GET pattern [pattern ...]`, `CONFIG SET notify-keyspace-events flags` | `CONFIG GET` knows four settings: `databases` (1), `maxmemory` (0), `maxmemory-policy` (`noeviction`) and `notify-keyspace-events`. `CONFIG SET` changes only `notify-keyspace-events` ([keyspace events](#keyspace-events)); other settings are fixed when the server starts. |
| `TIME` | |
| `DBSIZE` | Keys in the connection's keyspace. |
| `FLUSHDB [ASYNC\|SYNC]`, `FLUSHALL [ASYNC\|SYNC]` | Both erase the connection's keyspace; see [Sign in](#sign-in). The option is ignored. |
| `QUIT`, `RESET` | `RESET` ends subscriptions and transactions, clears `WATCH`, returns to RESP2 and signs the connection out (on a listener without a password it is back in the main keyspace). |

### Keys and expiry {#cmd-keys}

[API: keys](/api/keys/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `DEL key [key ...]`, `UNLINK key [key ...]` | Removes every type stored under each name. |
| `EXISTS key [key ...]`, `TOUCH key [key ...]` | `TOUCH` counts the keys that exist and changes nothing. |
| `TYPE key` | `string`, `hash`, `list`, `set`, `zset`, `stream`, `json`, `geo`, `pf` or `none`. See [Types](#types). |
| `RENAME key newkey`, `RENAMENX key newkey` | Moves every type stored under the name, with expiries. |
| `COPY source destination [DB 0] [REPLACE]` | |
| `KEYS pattern` | Glob with `*` and `?` only. |
| `SCAN cursor [MATCH pattern] [COUNT n] [TYPE type]` | See [SCAN](#scan). |
| `RANDOMKEY` | |
| `EXPIRE`, `PEXPIRE`, `EXPIREAT`, `PEXPIREAT key time [NX\|XX\|GT\|LT]` | `GT` or `LT` may be combined with `XX`. A time in the past deletes the key. |
| `TTL`, `PTTL`, `EXPIRETIME`, `PEXPIRETIME key` | `-1` without expiry, `-2` when the key does not exist. |
| `PERSIST key` | |

### Strings and counters {#cmd-strings}

[API: strings](/api/strings/), [counters](/api/counters/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `GET key`, `MGET key [key ...]` | |
| `SET key value [NX\|XX] [GET] [EX s\|PX ms\|EXAT unix-s\|PXAT unix-ms\|KEEPTTL]` | Expiry must be a positive integer. |
| `SETNX`, `SETEX key seconds value`, `PSETEX key ms value`, `GETSET` | |
| `MSET key value [key value ...]`, `MSETNX` | |
| `GETDEL key` | |
| `GETEX key [EX s\|PX ms\|EXAT unix-s\|PXAT unix-ms\|PERSIST]` | |
| `APPEND`, `STRLEN`, `GETRANGE key start end`, `SETRANGE key offset value` | Byte offsets. `SETRANGE` can grow a value to 16 MiB at most. |
| `INCR`, `DECR`, `INCRBY`, `DECRBY` | Integers up to ±9,007,199,254,740,991 (2^53 − 1). Beyond that: `ERR increment or decrement would overflow`. |
| `INCRBYFLOAT key amount` | The result is rounded to 15 significant digits, so `0.1` plus `0.2` gives `0.3`. |

### Bitmaps {#cmd-bits}

[API: bits](/api/bits/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `SETBIT key offset 0\|1`, `GETBIT key offset` | |
| `BITCOUNT key [start end [BYTE\|BIT]]` | |
| `BITOP AND\|OR\|XOR\|NOT destkey key [key ...]` | |

`BITPOS`, `BITFIELD` and `BITFIELD_RO` are not available over the Redis protocol.

### Hashes {#cmd-hashes}

[API: hashes](/api/hashes/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `HSET key field value [field value ...]`, `HMSET`, `HSETNX` | A field added to a hash that has an expiry gets the same expiry. |
| `HGET`, `HMGET`, `HGETALL`, `HKEYS`, `HVALS`, `HLEN`, `HEXISTS`, `HSTRLEN` | |
| `HDEL key field [field ...]` | |
| `HINCRBY`, `HINCRBYFLOAT` | |
| `HRANDFIELD key [count [WITHVALUES]]` | A negative count may repeat fields, as in Redis. |
| `HSCAN key cursor [MATCH pattern] [COUNT n]` | Returns the whole (filtered) hash at once with cursor `0`. |

Field expiry commands (`HEXPIRE`, `HTTL`, …) are not available.

### Lists {#cmd-lists}

[API: lists](/api/lists/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `LPUSH`, `RPUSH`, `LPUSHX`, `RPUSHX key element [element ...]` | |
| `LPOP`, `RPOP key [count]` | |
| `LRANGE`, `LINDEX`, `LLEN`, `LSET`, `LTRIM` | |
| `LREM key count element`, `LINSERT key BEFORE\|AFTER pivot element` | |
| `LPOS key element [RANK r] [COUNT n] [MAXLEN m]` | `MAXLEN` is accepted and ignored. |
| `LMOVE source destination LEFT\|RIGHT LEFT\|RIGHT`, `RPOPLPUSH` | |
| `BLPOP`, `BRPOP key [key ...] timeout` | See [Blocking commands](#blocking). |
| `BLMOVE source destination LEFT\|RIGHT LEFT\|RIGHT timeout`, `BRPOPLPUSH` | |

`LMPOP` and `BLMPOP` are not available.

### Sets {#cmd-sets}

[API: sets](/api/sets/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `SADD`, `SREM key member [member ...]` | |
| `SMEMBERS`, `SISMEMBER`, `SMISMEMBER`, `SCARD` | `SMEMBERS` is a set reply in RESP3. |
| `SPOP key [count]`, `SRANDMEMBER key [count]` | A negative `SRANDMEMBER` count may repeat members. |
| `SMOVE source destination member` | |
| `SINTER`, `SUNION`, `SDIFF key [key ...]` and `SINTERSTORE`, `SUNIONSTORE`, `SDIFFSTORE destination key [key ...]` | |
| `SINTERCARD numkeys key [key ...] [LIMIT n]` | |
| `SSCAN key cursor [MATCH pattern] [COUNT n]` | Returns the whole (filtered) set at once with cursor `0`. |

### Sorted sets {#cmd-sorted-sets}

[API: sorted sets](/api/sorted-sets/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `ZADD key [NX\|XX] [GT\|LT] [CH] [INCR] score member [score member ...]` | Scores must be finite: `inf` and `-inf` are refused. |
| `ZINCRBY`, `ZSCORE`, `ZMSCORE`, `ZCARD` | |
| `ZRANK`, `ZREVRANK key member` | Without the `WITHSCORE` option. |
| `ZCOUNT key min max`, `ZLEXCOUNT key min max` | Score bounds accept `(`, `-inf` and `+inf`. |
| `ZRANGE key start stop [BYSCORE] [REV] [LIMIT offset count] [WITHSCORES]` | `BYLEX` is not supported here; use `ZRANGEBYLEX`. |
| `ZREVRANGE key start stop [WITHSCORES]` | |
| `ZRANGEBYSCORE`, `ZREVRANGEBYSCORE key min max [WITHSCORES] [LIMIT offset count]` | |
| `ZRANGEBYLEX key min max [LIMIT offset count]` | |
| `ZREM`, `ZREMRANGEBYRANK`, `ZREMRANGEBYSCORE`, `ZREMRANGEBYLEX` | |
| `ZPOPMIN`, `ZPOPMAX key [count]`, `BZPOPMIN`, `BZPOPMAX key [key ...] timeout` | |
| `ZRANDMEMBER key [count [WITHSCORES]]` | |
| `ZUNION`, `ZINTER numkeys key [key ...] [WEIGHTS w ...] [AGGREGATE SUM\|MIN\|MAX] [WITHSCORES]` | Plain sets count as score 1, as in Redis. |
| `ZDIFF numkeys key [key ...] [WITHSCORES]` | |
| `ZUNIONSTORE`, `ZINTERSTORE destination numkeys key [key ...] [WEIGHTS …] [AGGREGATE …]`, `ZDIFFSTORE` | |
| `ZSCAN key cursor [MATCH pattern] [COUNT n]` | Returns the whole (filtered) sorted set at once with cursor `0`. |

`ZREVRANGEBYLEX`, `ZRANGESTORE`, `ZINTERCARD`, `ZMPOP` and `BZMPOP` are not available. A field added to a sorted set that has an expiry gets the same expiry.

### Streams {#cmd-streams}

[API: streams](/api/streams/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `XADD key [NOMKSTREAM] [MAXLEN\|MINID [=\|~] threshold [LIMIT n]] *\|id field value [field value ...]` | `~` trims exactly, which Redis allows; `LIMIT` is accepted and ignored. |
| `XLEN`, `XDEL key id [id ...]` | |
| `XRANGE`, `XREVRANGE key start end [COUNT n]` | |
| `XTRIM key MAXLEN\|MINID [=\|~] threshold` | |
| `XREAD [COUNT n] [BLOCK ms] STREAMS key [key ...] id [id ...]` | `$` means "entries added from now on". |

Consumer groups (`XGROUP`, `XREADGROUP`, `XACK`, `XPENDING`, `XCLAIM`, `XAUTOCLAIM`), `XINFO` and `XSETID` are not available.

### Geospatial {#cmd-geo}

[API: geospatial](/api/geospatial/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `GEOADD key longitude latitude member [...]` | Without the `NX`, `XX` and `CH` options. |
| `GEOPOS key member [member ...]` | |
| `GEODIST key member1 member2 [M\|KM\|MI\|FT]` | See [Differences](#differences). |
| `GEOSEARCH key FROMMEMBER member\|FROMLONLAT lon lat BYRADIUS r unit\|BYBOX w h unit [ASC\|DESC] [COUNT n [ANY]] [WITHCOORD] [WITHDIST]` | No `WITHHASH`. |

`GEOHASH`, `GEORADIUS`, `GEORADIUSBYMEMBER` and `GEOSEARCHSTORE` are not available.

### HyperLogLog {#cmd-hll}

[API: distinct counters](/api/distinct-counters/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `PFADD key element [element ...]`, `PFCOUNT key [key ...]`, `PFMERGE destkey sourcekey [...]` | Counts are exact, not estimates. See [Differences](#differences). |

### JSON {#cmd-json}

[API: JSON](/api/json/)

| Command | Supported arguments and behaviour |
| --- | --- |
| `JSON.SET key path value [NX\|XX]` | The value must be valid JSON text. |
| `JSON.GET key [path ...]` | A `$` path answers a list of matches; a legacy `.a.b` path answers the value. Several paths answer an object keyed by path. |
| `JSON.DEL key [path]` | |

Paths are JSONPath (`$`, `$.a.b`) or the legacy form (`.`, `.a.b`). The other RedisJSON commands (`JSON.NUMINCRBY`, `JSON.ARRAPPEND`, `JSON.MGET`, `JSON.TYPE`, …) are not available.

### Transactions {#cmd-transactions}

[API: transactions](/api/transactions/)

`MULTI`, `EXEC`, `DISCARD`, `WATCH key [key ...]`, `UNWATCH`. See [Transactions](#transactions).

### Pub/Sub {#cmd-pubsub}

[Publish and subscribe](/features/publish-subscribe/)

`PUBLISH channel message`, `SUBSCRIBE`, `PSUBSCRIBE`, `UNSUBSCRIBE`, `PUNSUBSCRIBE`, `PUBSUB CHANNELS [pattern]`, `PUBSUB NUMSUB [channel ...]`. `PUBSUB NUMPAT` and sharded Pub/Sub (`SSUBSCRIBE`, `SPUBLISH`) are not available. See [Pub/Sub](#pubsub).

## Transactions {#transactions}

`MULTI` starts queueing. Each command answers `QUEUED`, and `EXEC` runs them in order and answers with all their replies.

- **Queueing errors abort.** An unknown command, or one with the wrong number of arguments, is refused while queueing, and `EXEC` then answers `EXECABORT Transaction discarded because of previous errors.`
- **All or nothing on disk.** The queued commands' writes are kept in memory while `EXEC` runs and written as one batch when it finishes, so a crash or power cut during `EXEC` leaves all of them or none. Each queued command sees the writes of the commands before it.
- **Run-time errors do not undo.** A command that fails inside `EXEC` (for example `INCR` on text) puts its error in the reply array; the commands before and after it still run. This is how Redis behaves too.
- **Isolation from other Redis connections.** While `EXEC` runs, no command from any other Redis connection runs: they wait until it finishes.
- **Other kinds of client are not held back.** Writes from the HTTP API, gRPC and the native clients can happen while `EXEC` runs. The transaction does not see them halfway (its own writes land together at the end), and its writes win on keys both touch. `WATCH` the keys that must not change underneath: a watched key written meanwhile makes `EXEC` answer nil and write nothing.
- **Blocking commands inside `MULTI`** (`BLPOP`, `XREAD BLOCK`, …) do not wait: they answer at once, as in Redis.

**WATCH** makes `EXEC` conditional. `WATCH key` records a fingerprint of the key: every type stored under the name, its contents and its expiry. At `EXEC`, if any watched key's fingerprint has changed, `EXEC` runs nothing and answers nil, which clients report as a failed transaction (`WatchError` in redis-py, a rejected `exec()` in node-redis, `null` in ioredis). The check and the queued commands run without any other Redis connection in between, and the check is repeated just before the writes are committed, so a write from another kind of client during `EXEC` also aborts it.

- Writes from every client count, including the HTTP API, gRPC and native clients, and a key that expires.
- `EXEC` and `DISCARD` clear the watched keys; so does `UNWATCH`. `WATCH` inside `MULTI` is an error.
- `SUBSCRIBE`, `PSUBSCRIBE`, their unsubscribe commands, `AUTH` and `HELLO` inside `MULTI` answer `ERR Command not allowed inside a transaction`, and the `EXEC` that follows answers `EXECABORT`.
- **Difference from Redis:** Redis aborts when a watched key was written at all. SSDiskDB compares contents, so a write that leaves the key exactly as it was (the same value, the same expiry), or a key that is changed and changed back before `EXEC`, does not abort the transaction. Optimistic read-modify-write loops are not affected: a test of 5 connections each incrementing one counter 10 times with `WATCH` ended at exactly 50.

## Pub/Sub {#pubsub}

- `SUBSCRIBE`, `PSUBSCRIBE` (glob patterns with `*` and `?`) and their `UN` forms work as in Redis. `PUBLISH` answers the number of subscribers that received the message.
- **Channels belong to a keyspace**, like keys. A client signed in with a server ID publishes to and hears only that server ID's channels. In the main keyspace, those channels appear as `client:<server-id>:<channel>` (for example in `PUBSUB CHANNELS`).
- Messages published by the embedded Node.js API in the same server process reach Redis subscribers too.
- **RESP2:** a subscribed connection may only send `SUBSCRIBE`, `PSUBSCRIBE`, `UNSUBSCRIBE`, `PUNSUBSCRIBE`, `PING`, `QUIT` and `RESET`. Anything else answers `ERR Can't execute '<cmd>': only (P)SUBSCRIBE / (P)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context`. **RESP3:** messages arrive as push replies and the connection can run any command.
- Channel names and messages must be UTF-8 text.
- Messages are not stored: a subscriber that is not connected misses them.
- A subscriber that falls more than 32 MiB behind in reading is disconnected, as Redis does with slow subscribers.

## Keyspace events {#keyspace-events}

SSDiskDB publishes Redis-style keyspace notifications. They are off by
default. Turn them on with `CONFIG SET notify-keyspace-events KEA` (lost on
restart, as in Redis) or with the server option `--notify-keyspace-events KEA`
(`SSDISKDB_NOTIFY_KEYSPACE_EVENTS`). The flags are Redis' own: `K` and `E`
choose the `__keyspace@0__:<key>` and `__keyevent@0__:<event>` channels;
`g $ l s h z x t d` (or `A` for all of them) choose the classes. `e`, `m` and
`n` are accepted, but SSDiskDB never sends those events: it never evicts
keys, and it doesn't report key misses or new keys.

```bash
redis-cli CONFIG SET notify-keyspace-events KEA
redis-cli PSUBSCRIBE '__keyevent@0__:*'   # then, in another shell: redis-cli SET user:1 x
```

- Event names are Redis' own (`set`, `del`, `expire`, `expired`, `lpush`,
  `rename_from`, `hset`, `zadd`, `xadd`, `json.set`, …). A command that
  changes nothing (a `SET NX` that loses, `SADD` of a member that is already
  there) publishes nothing.
- Writes through the SSDiskDB API (HTTP, gRPC, SDKs) publish too, named after
  the operation (`zset` publishes `zadd`). Events are also ordinary pub/sub
  messages, so Server-Sent Events and gRPC subscribers receive them.
- Events stay inside the server ID's namespace: an app hears only about its
  own keys, without the namespace prefix. The setting itself applies to the
  whole server.
- `expired` is published when the sweeper or a read removes an expired key.
- Not published (yet): blocking pops' own command names (they publish
  `lpop`/`rpop`), the `atomic` and `batch` operations, and the 1.0 queue,
  lock and stream-group operations.

## Blocking commands {#blocking}

`BLPOP`, `BRPOP`, `BLMOVE`, `BRPOPLPUSH`, `BZPOPMIN`, `BZPOPMAX` and `XREAD … BLOCK` wait for data.

- **Timeouts:** seconds for the list and sorted-set commands, decimals allowed (`0.5`); milliseconds for `XREAD BLOCK`. `0` waits forever. A negative timeout answers `ERR timeout is negative`. On timeout the reply is nil.
- **Wake-up:** a waiting command wakes as soon as a write reaches one of its keys, from any client: Redis, HTTP, gRPC or native. It also looks again once a second, which catches keys that appear by `RENAME` or a restore.
- **One item, one consumer:** when several clients wait on the same list, each pushed item goes to exactly one of them. Which waiting client gets it first is not guaranteed to be the one that has waited longest.
- A client that disconnects while waiting takes nothing.
- Inside `MULTI`, blocking commands answer at once.

## SCAN {#scan}

- `SCAN` cursors are integers, as redis-py, go-redis and the other clients expect. Start with `0`; a reply cursor of `0` means the scan is complete.
- `COUNT` is the page size: 1 to 10,000, default 10. A page has at most that many keys and may have fewer.
- `MATCH` takes a glob with `*` and `?`. Character classes (`[abc]`) and backslash escapes are not supported.
- `TYPE` takes `string`, `hash`, `list`, `set`, `zset`, `stream`, `json`, `geo` or `pf`.
- The server remembers the newest 10,000 cursors (for all connections together), each for the keyspace that started it. An older or unknown cursor answers `ERR invalid cursor; start the scan again from 0`. Cursors do not survive a restart.
- A key that exists as more than one type is returned once per type.
- `HSCAN`, `SSCAN` and `ZSCAN` return the whole collection, filtered by `MATCH`, in one reply with cursor `0`. Clients that loop until the cursor is `0` (such as `hscan_iter`) work unchanged.

## Expiry {#expiry}

- `EX`, `EXAT`, `EXPIRE`, `EXPIREAT`, `SETEX` and `TTL` use seconds; `PX`, `PXAT`, `PEXPIRE`, `PEXPIREAT`, `PSETEX` and `PTTL` milliseconds. SSDiskDB stores expiry times in milliseconds.
- `TTL` rounds to the nearest second.
- `EXPIRE` and `PERSIST` apply to every type stored under the name.
- A hash or sorted set expires as a whole when set over Redis. A field added later to such a key gets the key's expiry, so it does not outlive the rest. (The native API can also give fields their own expiry; then `TTL` reports the time until the last field expires.)

## Values and types {#types}

**Values are binary-safe.** A value that is valid UTF-8 is stored as text; any other bytes are stored as bytes. Both come back exactly as sent, in string values, list items and set members.

**Keys, hash fields, sorted-set members, geo members, stream field names, channel names and Pub/Sub messages must be UTF-8 text.** Other bytes answer `ERR binary (non UTF-8) keys and members are not supported; must be valid UTF-8 text`.

**Values written by other clients.** The HTTP API, gRPC and the native clients can store numbers, objects and arrays. A Redis client reads them as JSON text:

| Written by the Node.js client | Read with a Redis client |
| --- | --- |
| `set("obj", { a: 1, b: [1, 2] })` | `GET obj` → `{"a":1,"b":[1,2]}` |
| `set("num", 42)` | `GET num` → `42`, and `INCR num` → `43` |
| `hset("h", "f", { deep: true })` | `HGET h f` → `{"deep":true}` |
| `rpush("l", [{ x: 1 }, 5])` | `LRANGE l 0 -1` → `{"x":1}`, `5` |

In the other direction, what a Redis client writes is text (or bytes): `SET n 7` stores the string `"7"`, which the native clients read as `"7"`.

**Types do not share one namespace.** In Redis a key has one type, and a command for another type answers `WRONGTYPE`. In SSDiskDB each type has its own space, so one name can hold a string, a hash and a list at the same time:

```text
SET dup s        → OK
HSET dup f v     → 1
LPUSH dup x      → 1
TYPE dup         → string
GET dup          → "s"
HGET dup f       → "v"
DEL dup          → 1   (removes all three)
```

- `TYPE` answers the first type found, in the order string, hash, zset, list, set, pf, geo, stream, json.
- `DEL`, `UNLINK`, `RENAME`, `COPY`, `EXPIRE`, `PERSIST`, `TTL` and `WATCH` act on every type under the name. `SCAN` lists the name once per type.
- Commands for one type do not see the others: `GET` on a name that holds only a hash answers nil, not `WRONGTYPE`.
- Geo sets (`geo`), HyperLogLogs (`pf`) and JSON documents (`json`) are types of their own. In Redis they are a sorted set, a string and `ReJSON-RL`, so `ZRANGE` on a geo set or `GET` on a HyperLogLog does not read them here.

## RESP2 and RESP3 {#protocol}

A connection starts in RESP2. `HELLO 3` switches it to RESP3, `HELLO 2` or `RESET` back. In our tests, node-redis 6, ioredis 6 and redis-py with `protocol=3` used RESP3; node-redis 5 and redis-py by default used RESP2. Both work.

In RESP3, hashes and `CONFIG GET` answer maps, `SMEMBERS` and set operations answer sets, scores answer doubles, nil is `_`, `ZRANGE … WITHSCORES` answers `[member, score]` pairs, `XREAD` answers a map and Pub/Sub messages are push replies. In RESP2, scores are bulk strings and pairs are flattened, as in Redis.

## Limits {#limits}

| Limit | Value | When exceeded |
| --- | --- | --- |
| Arguments per command | 1,048,576 including the command name, within the 16 MiB request limit | The listener answers `ERR invalid RESP array length` and closes the connection. |
| One argument | 16 MiB | The connection is closed. |
| One request, buffered | 16 MiB | The connection is closed with `ERR request exceeds maximum size`. |
| Inline command line | 64 KiB | The connection is closed. |
| Pipelined commands waiting on one connection | 1,024 | Not refused: the listener stops reading until the queue shrinks. A pipeline of 20,000 commands is answered in order. |
| Unread Pub/Sub output | 32 MiB | The subscriber is disconnected. |
| SCAN cursors remembered | 10,000 | `ERR invalid cursor; start the scan again from 0`. |
| Integer values | ±(2^53 − 1) | `INCR` and friends answer `ERR increment or decrement would overflow`. |
| Sorted-set scores | finite numbers | `ERR infinite scores are not supported`. |

## Not supported {#not-supported}

- **Lua and functions:** `EVAL`, `EVALSHA`, `EVAL_RO`, `SCRIPT`, `FUNCTION`, `FCALL`. Libraries that depend on them (BullMQ, redis-py `Lock`) do not work.
- **Stream consumer groups:** `XGROUP`, `XREADGROUP`, `XACK`, `XPENDING`, `XCLAIM`, `XAUTOCLAIM`, and `XINFO`.
- **Cluster and replication:** `CLUSTER`, `READONLY`, `REPLICAOF`, `WAIT`, Sentinel. SSDiskDB is a single server.
- **Databases other than 0:** `SELECT` with another index, `SWAPDB`, `MOVE`.
- **ACL users:** there is no `ACL` command. Users are the `default` user (listener password) and server IDs with their API keys, managed in the dashboard or with `ssdiskdb server`.
- **Modules:** only `JSON.SET`, `JSON.GET` and `JSON.DEL`. No RediSearch, time series or Bloom filters.
- **Bit fields:** `BITFIELD`, `BITFIELD_RO`, `BITPOS`.
- **Other commands** that are not in the [command list](#commands), for example `SORT`, `OBJECT`, `DUMP`/`RESTORE`, `MEMORY`, `SLOWLOG`, `LATENCY`, `MONITOR`, `CLIENT TRACKING` (client-side caching), `CONFIG SET`, `GEORADIUS`, `LMPOP`, `ZRANGESTORE` and hash field expiry.

## Differences from Redis {#differences}

Behaviour a Redis application might notice, all observed on a running server:

- **One name, several types.** No `WRONGTYPE` between types; `TYPE` reports the first type; `DEL` and `EXPIRE` act on all of them. See [Values and types](#types).
- **WATCH compares contents.** A same-value rewrite, or a change undone before `EXEC`, does not abort. See [Transactions](#transactions).
- **MULTI/EXEC is isolated from Redis connections only**, not from HTTP, gRPC or native clients.
- **HSCAN, SSCAN, ZSCAN** return everything in one reply.
- **KEYS and SCAN MATCH** support `*` and `?` but not `[...]` or `\` escapes.
- **TYPE names:** geo sets are `geo` (Redis: `zset`), HyperLogLogs `pf` (Redis: `string`) and JSON documents `json` (Redis: `ReJSON-RL`).
- **HyperLogLog counts are exact.** `PFCOUNT` answers the true number of distinct elements, and the key grows with every distinct element, unlike Redis's fixed 12 KB estimate.
- **GEODIST and WITHDIST** use the exact great-circle formula on the stored coordinates. Redis rounds coordinates through a 52-bit geohash first, so results can differ slightly: Palermo to Catania is `166274.2578` m here and `166274.1516` m in the Redis documentation, `166.2743` km here and `166.2742` km there.
- **Integers** are limited to ±(2^53 − 1) instead of ±(2^63 − 1).
- **Scores** must be finite.
- **More than 1,023 arguments** in one command closes the connection. See [Limits](#limits).
- **`INFO` and `HELLO` report version 7.0.0** so that clients enable their modern code paths. It does not mean every Redis 7 behaviour is present.
- **`CONFIG GET`** knows three settings, and `CONFIG SET` is refused.
- **FLUSHALL with the listener password** erases every server ID's keys too.

## Find commands your application uses that are missing {#unsupported}

Every command the listener does not know answers `ERR unknown command '<name>'` and is counted:

- `ssdiskdb info` shows the counts under `stats.unsupportedCommands`, for example `"EVAL": 5, "EVALSHA": 2`.
- The Prometheus endpoint `/metrics` exports `ssdiskdb_resp_unsupported_commands_total{command="EVAL"}`. It needs `Authorization: Bearer <SSDISKDB_METRICS_TOKEN>` or an admin session; see [Monitoring](/monitoring/).

Before you switch, ask your current Redis which commands your application sends:

```bash
npx ssdiskdb migrate commands --source redis://localhost:6379
```

It reads Redis's `INFO commandstats` and marks each command `ok` or `UNSUPPORTED`. See [Migrate from Redis](/guides/migrate-from-redis/).

## Security {#security}

- Loopback only by default; any other address needs a password and TLS.
- The listener closes a connection that sends an HTTP request line or a `Host:` header (`ERR Protocol error: this looks like an HTTP request; closing the connection`), before anything else it sent runs. A web page in a browser therefore cannot drive the port.
- Server-ID connections are re-checked every second, so blocking a server ID in the dashboard cuts off its open Redis connections.
- Failed sign-ins are not rate-limited on this port.

## Related documentation {#related}

- [Migrate from Redis](/guides/migrate-from-redis/)
- [API reference](/api/), with the Redis equivalent of every operation
- [Run in the background](/guides/run-in-background/)
- [TLS](/security/tls/)
- [Node.js](/sdks/nodejs/), [Python](/sdks/python/) and [Go](/sdks/go/) clients
