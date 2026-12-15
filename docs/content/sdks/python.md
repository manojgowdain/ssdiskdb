---
title: "SSDiskDB Python Client: Install, Connect, Use"
description: "The SSDiskDB client for Python 3.9 and newer: connect with an ssdiskdb:// address, every operation with type hints, asyncio, errors, TLS and redis-py."
keywords: ["SSDiskDB Python","Python key value database client","SSDiskDB asyncio","pip install ssdiskdb","Python persistent cache client","SSDiskDB Python SDK"]
slug: /sdks/python/
sidebar_position: 2
---

The Python client talks to an SSDiskDB server over HTTP or HTTPS. It has every data operation, type hints for all of them, a thread-safe client and one for asyncio, and no dependencies outside the standard library. It needs Python 3.9 or newer.

| Package | Version | Source | Works with |
| --- | --- | --- | --- |
| [`ssdiskdb` on PyPI](https://pypi.org/project/ssdiskdb/) | 0.1.0 | [`python-sdk/`](https://github.com/manojgowdain/ssdiskdb/tree/main/python-sdk) | SSDiskDB 0.4.1 and newer; operations added in 0.5 need a 0.5 server |

New to SSDiskDB? [Get started in Python](/guides/get-started-python/) walks from installing the server to a working program. On every other page of these docs, choose the **Python** tab once and the whole site shows Python.

## Install {#install}

```bash
pip install ssdiskdb
```

With Poetry or uv: `poetry add ssdiskdb` or `uv add ssdiskdb`. Check the install with `python -c "import ssdiskdb; print(ssdiskdb.__version__)"`.

You also need a running server: `ssdiskdb start`, or the [background service](/guides/run-in-background/) the install script sets up. Unlike the Node.js package, the Python client cannot run the database inside your process.

## Connect {#connect}

Create a server ID on the database server. It prints the API key:

```bash
ssdiskdb server add my-app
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

`connect()` checks the server and the API key straight away. `SSDiskDB.from_url()` takes the same arguments and connects on the first call instead. One client can be shared by all threads of a process.

| Address | Meaning |
| --- | --- |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | HTTP. Use it on a network you trust. |
| `ssdiskdb+https://<api-key>@<host>:<port>/<server-id>` | HTTPS, for a server with a [TLS certificate](/security/tls/). |
| `https://<host>:<port>/<path>` with `api_key=` and `server_id=` | HTTPS behind a proxy that serves SSDiskDB under a path. |

The port is 8971 if you leave it out. Options of `connect()` and `from_url()`:

- `timeout=30.0`: seconds to wait for each network read or write; `None` for no limit.
- `connect_timeout=5.0`: seconds to wait for a new connection.
- `max_idle_connections=10`: connections kept open for reuse.
- `ssl_context`: for example `ssl.create_default_context(cafile="ca.pem")` for a private certificate authority.

## Operations {#operations}

Methods have the names of the server's operations in snake case; `del` is `delete`. The [API reference](/api/) shows the Python call and its answer for each one.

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

# All or nothing, and only if the check holds
db.atomic(
    [{"type": "incr", "key": "stock", "by": -1}, {"type": "set", "key": "order:1", "value": "reserved"}],
    checks=[{"key": "stock", "equals": 5}],
)
db.cas("version", 1, 2)                         # compare and set
db.cas("version", ssdiskdb.MISSING, 1)          # only if it does not exist
```

Things to know:

- **Durations are milliseconds**: `ttl_ms` arguments and the result of `ttl()`, which is -1 for a key without expiry and -2 for a missing key. `ttl_ms` also takes a `timedelta`.
- Values are JSON types or `bytes`. Bytes come back as bytes when they are the whole value of a key, a hash field or a JSON document. Inside lists, sets, stream fields and dicts the server does not keep them: encode them yourself there, for example as base64.
- Integers beyond 2^53 - 1 raise `ValueError`, because the server would round them. Store them as strings.
- A stored `None` and a missing key both read as `None`; `exists()` tells them apart.
- `flush()` and `flushall()` delete your server ID's namespace only.

## asyncio {#asyncio}

```python
from ssdiskdb import AsyncSSDiskDB

async with await AsyncSSDiskDB.connect("ssdiskdb://<api-key>@localhost:8971/my-app") as db:
    await db.set("k", 1)
    async for key in db.scan_iter():
        print(key)
```

`AsyncSSDiskDB` runs the synchronous client in the event loop's thread pool, so it does not block the loop. The pool's size limits how many calls run at the same time.

## Errors {#errors}

All exceptions derive from `ssdiskdb.SSDiskDBError`.

| Exception | Meaning |
| --- | --- |
| `ConfigurationError` | The address or an option is wrong. |
| `AuthenticationError` | The server refused the API key or server ID. |
| `OperationError` | The server refused or failed the operation. `status` is 400 for a mistake in the request, otherwise 500. |
| `SSDiskDBConnectionError` | The server can't be reached, or the connection failed. |
| `SSDiskDBTimeoutError` | A connection error caused by a timeout. |

If the connection fails after a write was sent, nobody can know whether the server applied it. The client does not send it again: it raises a connection error with `outcome_unknown` set to `True`, and you decide. A read that fails on a reused connection is repeated once on a new one.

## Or use redis-py {#redis}

The server also speaks the Redis protocol, so redis-py works too, and sees the same keys when it signs in with the same server ID:

```python
import redis

r = redis.Redis.from_url("redis://my-app:<api-key>@localhost:6379", decode_responses=True)
```

Choose this client for typed values (numbers and dicts come back as such) and for HTTPS through proxies. Choose redis-py for pub/sub, blocking commands such as `blpop`, and code that already uses it. redis-py's `Lock` does not work, because SSDiskDB has no Lua scripts. See [Redis compatibility](/resp/).

## Related documentation {#related}

- [ssdiskdb on PyPI](https://pypi.org/project/ssdiskdb/) and its [changelog](https://github.com/manojgowdain/ssdiskdb/blob/main/python-sdk/CHANGELOG.md)
- [API reference: every operation in Python](/api/)
- [Go client](/sdks/go/)
- [Node.js client](/sdks/nodejs/)
- [Authentication and API keys](/security/authentication/)
- [Redis compatibility](/resp/)
