# SSDiskDB client for Python

A small client for [SSDiskDB](https://github.com/manojgowdain/ssdiskdb), a disk-based key-value database with Redis-like data types.

- Python 3.9 or newer, no dependencies.
- One thread-safe client class, `SSDiskDB`, and `AsyncSSDiskDB` for asyncio.
- Type hints for every method.

It talks to the server's HTTP port (8971 by default). The embedded mode of the Node.js package, where the database runs inside your process, does not exist here: you need a running server.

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

with ssdiskdb.connect("ssdiskdb://<api-key>@localhost:8971/my-app") as db:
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
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | HTTP. The API key and the data are not encrypted: use it on a trusted network only. |
| `ssdiskdb+https://<api-key>@<host>:<port>/<server-id>` | HTTPS, for a server started with `--tls-cert` and `--tls-key`. |
| `https://<host>:<port>` with `api_key=` and `server_id=` | The same, also for a path behind a proxy. |

The port of the two `ssdiskdb` forms is 8971 if you leave it out.

`ssdiskdb+grpc://` URLs are refused: this client does not speak gRPC.

Options of `connect()`, `from_url()` and the constructor:

- `timeout=30.0`: seconds to wait for data from the server; `None` for no limit. It applies to each network read or write, not to the call as a whole.
- `connect_timeout=5.0`: seconds to wait for a new connection.
- `max_idle_connections=10`: connections kept open for reuse.
- `ssl_context`: for example `ssl.create_default_context(cafile="ca.pem")` for a private certificate authority.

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
- Publish/subscribe and `MULTI`/`EXEC` are not available to remote clients. Use `atomic()`.
- `flush()` and `flushall()` delete your namespace only.

## Errors

All exceptions derive from `SSDiskDBError`.

| Exception | Meaning |
| --- | --- |
| `ConfigurationError` | The URL or an option is wrong. |
| `AuthenticationError` | The server refused the API key or server ID. |
| `OperationError` | The server refused or failed the operation; `status` is 400 for a mistake in the request, otherwise 500. |
| `SSDiskDBConnectionError` | The server is unreachable or the connection failed. |
| `SSDiskDBTimeoutError` | A connection error caused by a timeout. |

If the connection fails after a write was sent, nobody can tell whether the server applied it. The client does not repeat it: it raises a connection error with `outcome_unknown` set to `True`, and you decide. A read that fails on a reused connection is repeated once on a new one.

## asyncio

```python
from ssdiskdb import AsyncSSDiskDB

async with await AsyncSSDiskDB.connect("ssdiskdb://<api-key>@localhost:8971/my-app") as db:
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
SSDISKDB_CLI=/path/to/dist/cjs/cli/index.js pytest
```

With `node` on the PATH, the tests start a server in a temporary folder. `SSDISKDB_TEST_URL` uses a running server instead and **deletes everything in that URL's namespace**. Without either, only the unit tests run.

## License

Apache-2.0
