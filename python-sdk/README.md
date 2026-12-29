# SSDiskDB client for Python

> **Coming from 0.1?** `ssdiskdb://` now means gRPC: change port 8971 to **8972** in the address, or
> write `ssdiskdb+http://` to stay on HTTP. To keep the old client: `pip install ssdiskdb==0.1.0`.
> It works with SSDiskDB 0.5 servers and the 1.0 [preview](https://ssdiskdb.manojgowda.in/docs/ssdiskdb-1-0/).

A small client for [SSDiskDB](https://github.com/manojgowdain/ssdiskdb), a disk-based key-value database with Redis-like data types.

- Python 3.9 or newer; `grpcio` and `protobuf` are the only dependencies.
- One thread-safe client class, `SSDiskDB`, and `AsyncSSDiskDB` for asyncio.
- Type hints for every method.

It talks to the server over gRPC (port 8972 by default), or over its HTTP API if you ask for it. The embedded mode of the Node.js package, where the database runs inside your process, does not exist here: you need a running server.

## Install

```bash
pip install ssdiskdb
```

Or from a checkout of the repository: `pip install ./python-sdk`.

## Connect

Register your application on the server machine. `my-app` is the server ID, which names your namespace; the command prints the API key.

```bash
ssdiskdb server add my-app
ssdiskdb start
```

```python
from datetime import timedelta
import ssdiskdb

with ssdiskdb.connect("ssdiskdb://<api-key>@localhost:8972/my-app") as db:
    db.set("user:1", {"name": "Asha"}, ttl_ms=60_000)
    db.set("token", b"\x00\x01", ttl_ms=timedelta(minutes=5))

    db.get("user:1")   # {'name': 'Asha'}
    db.get("token")    # b'\x00\x01'
    db.get("missing")  # None

    for key in db.scan_iter(match="user:*"):
        print(key)
```

`connect()` checks the server and the API key at once. `SSDiskDB.from_url()` takes the same arguments and only connects on the first call.

| URL | Meaning |
| --- | --- |
| `ssdiskdb://<api-key>@<host>/<server-id>` | gRPC with TLS on port 443: a public address. |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | gRPC to that port (the server's is 8972). TLS, except to this computer; `?tls=true` or `?tls=false` at the end overrides it. |
| `ssdiskdb://…` with `transport="http"` or `"https"` | The HTTP API; the server's port is 8971. Without a port, 443 for HTTPS and 80 for HTTP. |
| `ssdiskdb+grpc://…`, `ssdiskdb+http://…`, `ssdiskdb+https://…` | The 0.x forms still work: ports 8972 and 8971 unless given, and TLS with `+https` only. |
| `https://<host>:<port>` with `api_key=` and `server_id=` | HTTPS, also for a path behind a proxy. |

Without TLS the API key and the data are not encrypted: use that on a trusted network only.

Options of `connect()`, `from_url()` and the constructor:

- `transport`: `"grpc"` (the default), `"http"` or `"https"`. One that disagrees with a `ssdiskdb+…://` URL is an error.
- `timeout=30.0`: seconds to wait for the answer of a call; `None` for no limit. With HTTP it applies to each network read or write, not to the call as a whole.
- `connect_timeout=5.0`: seconds to wait for a new connection.
- `root_certificates`: gRPC: PEM bytes of a private certificate authority. `private_key` and `certificate_chain` add a client certificate.
- `ssl_context`: HTTPS: for example `ssl.create_default_context(cafile="ca.pem")` for a private certificate authority.
- `max_idle_connections=10`: HTTP: connections kept open for reuse.

A gRPC client keeps one connection that all threads share, and opens it again when it breaks. `db.server_version` is the server's version after `connect()` (`None` from a server before 1.0).

## Operations

Method names are those of the server's operations in snake_case; `del` is `delete`.

```python
db.incr("views")
db.mset({"a": 1, "b": 2})
db.mget(["a", "b"])                             # [1, 2]

db.hset("profile", "role", "admin")
db.hgetall("profile")                           # {'role': 'admin'}

db.zset("scores", "asha", 10)
db.zrevrange("scores", 0, 9, with_scores=True)  # [('asha', 10.0)]

db.rpush("queue", "job-1", "job-2")
db.lpop("queue")                                # 'job-1'

db.jsonset("doc", {"user": {"name": "Asha"}})
db.jsonget("doc", "$.user.name")                # 'Asha'

# All or nothing, and only if the check holds:
db.atomic(
    [{"type": "incr", "key": "stock", "by": -1}, {"type": "set", "key": "order:1", "value": "reserved"}],
    checks=[{"key": "stock", "equals": 5}],
)
db.cas("version", 1, 2)                         # compare and set
db.cas("version", ssdiskdb.MISSING, 1)          # only if it does not exist

# Rate limiting: 100 requests a minute per user (token bucket)
check = db.rate_limit("api:user:1", limit=100, period_ms=60_000)
if not check.allowed:
    print(f"Too many requests, retry in {check.retry_after} ms")
```

Things to know:

- **Durations are milliseconds**, in `ttl_ms` arguments and in the result of `ttl()`, which is -1 for a key without expiry and -2 for a missing key. `ttl_ms` also accepts a `timedelta`.
- Values are JSON types or `bytes`. `bytes` come back unchanged as the whole value of a string key, hash field or JSON document. The server does not keep them **inside** lists, sets, stream fields or dicts: there they come back as `{'type': 'Buffer', 'data': [...]}`. Encode them yourself, for example with base64.
- Integers beyond 2^53 - 1 raise `ValueError`, because the server would round them. Store them as strings.
- A stored `None` and a missing key both read as `None`; `exists()` tells them apart.
- `mset`, `mget`, `mdelete`, `batch`, `cas` and the keys of `atomic` work on string keys (and hash fields in `atomic`), not on lists, sets and so on.
- `MULTI`/`EXEC` is not available to remote clients. Use `atomic()`.
- `flush()` and `flushall()` delete your namespace only.

## Queues, topics, locks and messages

These need a 1.0 server. Times are milliseconds.

```python
# A job queue: a returned value completes the job, an exception fails the attempt
emails = db.queue("emails")
emails.add({"to": "asha"}, attempts=3, job_id="welcome-asha")  # an ID that exists adds nothing
worker = emails.process(lambda job: print(job["data"]["to"]), concurrency=4)
worker.stop()                                   # when your program ends: finishes the work in hand

# An event topic: every group gets every event
orders = db.topic("orders")
billing = orders.group("billing").consume(lambda entry: print(entry))
orders.publish({"id": 1})
billing.stop()

# A lock, renewed until the block ends; LockTaken if it stays taken for `wait`
with db.with_lock("invoice-42", wait=5_000) as lease:
    print(lease["token"])                       # a fencing token: higher for every new holder

leader = db.elect_leader("scheduler")           # leader.is_leader; leader.stop() steps down

db.publish("news.sport", "goal")                # how many subscribers received it
```

`process`, `consume` and `elect_leader` work in background threads. `request(subject, message)` waits for one reply. This client can publish but not subscribe: subscribe with the Node.js client, a Redis library or `GET /v1/subscribe`.

With `AsyncSSDiskDB`, `publish` and `request` are coroutines. `queue`, `topic`, `lock`, `with_lock` and `elect_leader` return the same blocking objects as the synchronous client: call their methods with `asyncio.to_thread`.

## Errors

All exceptions derive from `SSDiskDBError`.

| Exception | Meaning |
| --- | --- |
| `ConfigurationError` | The URL or an option is wrong. |
| `AuthenticationError` | The server refused the API key or server ID. |
| `OperationError` | The server refused or failed the operation; `status` is 400 for a mistake in the request, 413 for a request over the server's limits, otherwise 500. |
| `SSDiskDBConnectionError` | The server is unreachable or the connection failed. |
| `SSDiskDBTimeoutError` | A connection error caused by a timeout. |

If the connection fails after a write was sent, nobody can tell whether the server applied it. The client does not repeat it: it raises a connection error with `outcome_unknown` set to `True`, and you decide. A read that loses its connection is repeated once.

## asyncio

```python
from ssdiskdb import AsyncSSDiskDB

async with await AsyncSSDiskDB.connect("ssdiskdb://<api-key>@localhost:8972/my-app") as db:
    await db.set("k", 1)
    async for key in db.scan_iter():
        print(key)
```

`AsyncSSDiskDB` runs the synchronous client in the event loop's default thread pool (`asyncio.to_thread`). It does not block the loop, but the pool's size limits how many calls run at once. Cancelling a call does not undo a request that was already sent.

## Or use an existing Redis library

The server can also speak the Redis protocol, so you may not need this package. The background service (`ssdiskdb service install`) opens a port for Redis clients, 6379 by default; otherwise start the server with one:

```bash
ssdiskdb start --resp-port 6379
```

```python
import redis

r = redis.Redis.from_url("redis://<server-id>:<api-key>@localhost:6379")
```

Which keys you see depends on how you sign in:

- `redis://<server-id>:<api-key>@localhost:6379` opens the namespace of that server ID: the **same keys** as this package with the same server ID. This needs SSDiskDB 0.5 or newer.
- The listener's own password (`redis://default:<password>@localhost:6379`; `ssdiskdb service url` prints it) opens the server's main keyspace. `redis://localhost:6379` without a password works only on a server started with `--resp-port` and no `--resp-password`; the background service always sets one. This package always works inside its server ID's namespace, so the two **do not see each other's keys**.

The server supports a subset of the Redis commands. Lua scripts (`EVAL`) are not supported, nor is anything built on them, such as the `Lock` of redis-py.

## Tests

```bash
pip install -e ".[dev]"
SSDISKDB_SERVER=/path/to/ssdiskdb-server pytest
python scripts/generate_proto.py --check   # the compiled gRPC contract is up to date
```

The tests start that server in a temporary folder and run over gRPC and HTTP. `SSDISKDB_CLI=/path/to/dist/cjs/cli/index.js` starts the 0.x Node.js server instead. `SSDISKDB_TEST_GRPC_URL` and `SSDISKDB_TEST_URL` (HTTP) use a running server and **delete everything in that URL's namespace**. Without either, only the unit tests run.

## License

Apache-2.0
