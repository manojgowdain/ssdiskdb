"""End-to-end test of the published Python client (ssdiskdb on PyPI) and redis-py
against a running SSDiskDB 0.5 server. Reads connection strings from ../.env."""

import asyncio
import os
import sys
import time
from pathlib import Path

import redis
import redis.asyncio as aredis
import ssdiskdb

_env_file = Path(__file__).resolve().parent.parent / ".env"
ENV = dict(
    line.split("=", 1)
    for line in (_env_file.read_text().splitlines() if _env_file.exists() else [])
    if "=" in line
)
# Variables already set win (conformance/run.mjs sets them).
ENV.update({k: v for k, v in os.environ.items() if (k.startswith("SSDISKDB_") or k == "REDIS_URL") and v})
# conformance/run.mjs runs this once per transport. Clients before 1.0 know HTTP only.
OPTIONS = {"transport": ENV.get("SSDISKDB_TRANSPORT") or "http"} if int(ssdiskdb.__version__.split(".")[0]) >= 1 and ENV["SSDISKDB_URL"].startswith("ssdiskdb://") else {}
P = "py:"  # key prefix owned by this test
results = []


def check(name, fn):
    try:
        out = fn()
        ok = out is not False
        results.append((ok, name, "" if ok else "returned False"))
    except Exception as exc:  # noqa: BLE001 - report every failure
        results.append((False, name, f"{type(exc).__name__}: {exc}"))


def eq(actual, expected):
    if actual != expected:
        raise AssertionError(f"expected {expected!r}, got {actual!r}")
    return True


def native(db):
    check("strings: set/get object", lambda: db.set(P + "user", {"name": "Asha", "n": 1}) and eq(db.get(P + "user"), {"name": "Asha", "n": 1}))
    check("strings: missing key is None", lambda: eq(db.get(P + "missing"), None))
    check("strings: nx refuses existing", lambda: eq(db.set(P + "user", 1, nx=True), False))
    check("strings: mset/mget", lambda: db.mset([(P + "a", 1), (P + "b", "two")]) is None or True)
    check("strings: mget values", lambda: eq(db.mget([P + "a", P + "b", P + "nope"]), [1, "two", None]))
    check("ttl: set with ttl_ms", lambda: db.set(P + "t", "x", ttl_ms=60_000) and 0 < db.ttl(P + "t") <= 60_000)
    check("ttl: persist -> -1", lambda: db.persist(P + "t") and eq(db.ttl(P + "t"), -1))
    check("ttl: missing -> -2", lambda: eq(db.ttl(P + "missing"), -2))
    check("ttl: expiry actually expires", lambda: db.set(P + "short", 1, ttl_ms=300) and (time.sleep(1.2) or True) and eq(db.get(P + "short"), None))
    check("counters: incr/decr", lambda: eq(db.incr(P + "views"), 1) and eq(db.incrby(P + "views", 5), 6) and eq(db.decr(P + "views"), 5))
    check("hashes: hset/hget/hgetall", lambda: (db.hset(P + "h", "f", "v"), db.hset(P + "h", "n", 2)) and eq(db.hget(P + "h", "f"), "v") and eq(db.hgetall(P + "h"), {"f": "v", "n": 2}))
    check("hashes: hincrby", lambda: eq(db.hincrby(P + "h", "n", 3), 5))
    check("lists: rpush/lrange/lpop", lambda: eq(db.rpush(P + "l", "a", "b", "c"), 3) and eq(db.lrange(P + "l", 0, -1), ["a", "b", "c"]) and eq(db.lpop(P + "l"), "a"))
    check("sets: sadd/smembers/sismember", lambda: eq(db.sadd(P + "s", "x", "y", "x"), 2) and eq(sorted(db.smembers(P + "s")), ["x", "y"]) and db.sismember(P + "s", "x"))
    check("zsets: zset/zrevrange with scores", lambda: (db.zset(P + "z", "a", 1), db.zset(P + "z", "b", 3), db.zset(P + "z", "c", 2)) and eq(db.zrevrange(P + "z", 0, 1, with_scores=True), [("b", 3), ("c", 2)]))
    check("zsets: zrangebyscore/zincrby/zrank", lambda: eq(db.zrangebyscore(P + "z", 1, 2), ["a", "c"]) and eq(db.zincrby(P + "z", "a", 10), 11) and eq(db.zrank(P + "z", "a"), 2))
    check("json: jsonset/jsonget path", lambda: db.jsonset(P + "j", {"u": {"name": "Ada", "tags": [1]}}) is None and eq(db.jsonget(P + "j", "$.u.name"), "Ada"))
    check("streams: xadd/xrange", lambda: db.xadd(P + "x", {"e": "click"}) and eq(len(db.xrange(P + "x")), 1))
    check("geo: geoadd/geosearch", lambda: eq(db.geoadd(P + "g", [(77.59, 12.97, "blr"), (72.87, 19.07, "bom")]), 2) and eq(db.geosearch(P + "g", 77.6, 12.97, 50, "km"), ["blr"]))
    check("atomic: check passes", lambda: db.atomic([{"type": "set", "key": P + "acct", "value": 100}], checks=[{"key": P + "acct", "exists": False}]).ok)
    check("atomic: check fails, nothing applied", lambda: eq(db.atomic([{"type": "set", "key": P + "acct", "value": 0}], checks=[{"key": P + "acct", "equals": 999}]).ok, False) and eq(db.get(P + "acct"), 100))
    check("cas: matches / mismatches", lambda: db.cas(P + "acct", 100, 90) and eq(db.cas(P + "acct", 100, 80), False) and eq(db.get(P + "acct"), 90))
    check("scan: prefix", lambda: eq(sorted(k for k, _ in db.scan(prefix=P + "a", limit=10).entries if k in (P + "a", P + "acct")), [P + "a", P + "acct"]))
    check("errors: incr on text raises", lambda: _raises(lambda: db.incr(P + "b"), ssdiskdb.errors.OperationError))


def _raises(fn, exc_type):
    try:
        fn()
    except exc_type:
        return True
    raise AssertionError(f"expected {exc_type.__name__}")


def cleanup(db):
    for key in db.keys(P + "*"):
        db.delete(key)


async def async_client():
    db = await ssdiskdb.AsyncSSDiskDB.connect(ENV["SSDISKDB_URL"], **OPTIONS)
    try:
        await db.set(P + "async", {"ok": True})
        eq(await db.get(P + "async"), {"ok": True})
        await db.delete(P + "async")
    finally:
        await db.close()
    return True


def redis_py(protocol):
    r = redis.Redis.from_url(ENV["REDIS_URL"], decode_responses=True, protocol=protocol)
    k = f"{P}redis{protocol}"
    check(f"redis-py p{protocol}: set/get EX", lambda: r.set(k, "Ada", ex=3600) and eq(r.get(k), "Ada") and 0 < r.ttl(k) <= 3600)
    check(f"redis-py p{protocol}: hash", lambda: r.hset(k + ":h", mapping={"a": "1"}) == 1 and eq(r.hgetall(k + ":h"), {"a": "1"}))
    check(f"redis-py p{protocol}: zset", lambda: r.zadd(k + ":z", {"m": 2}) == 1 and eq([tuple(x) for x in r.zrange(k + ":z", 0, -1, withscores=True)], [("m", 2.0)]))
    check(f"redis-py p{protocol}: pipeline transaction", lambda: eq(r.pipeline().incr(k + ":c").incr(k + ":c").execute(), [1, 2]))
    check(f"redis-py p{protocol}: json().set/get", lambda: r.json().set(k + ":j", "$", {"a": 1}) and eq(r.json().get(k + ":j", "$.a"), [1]))
    r.delete(k, k + ":h", k + ":z", k + ":c", k + ":j")
    r.close()


def main():
    with ssdiskdb.connect(ENV["SSDISKDB_URL"], **OPTIONS) as db:
        native(db)
        check("async client: set/get/delete", lambda: asyncio.run(async_client()))
        # Shared keyspace: a key written natively is visible to redis-py under the same server ID
        db.set(P + "shared", "hello")
        check("cross: native -> redis-py same server ID", lambda: eq(redis.Redis.from_url(ENV["REDIS_URL"], decode_responses=True).get(P + "shared"), "hello"))
        if ENV.get("SSDISKDB_OTHER_URL"):
            check("isolation: other server ID cannot see key", lambda: eq(ssdiskdb.connect(ENV["SSDISKDB_OTHER_URL"], **OPTIONS).get(P + "shared"), None))
        else:
            print("SSDISKDB_OTHER_URL not set, isolation check skipped", file=sys.stderr)
        check("auth: wrong API key is refused", lambda: _raises(lambda: ssdiskdb.connect(ENV["SSDISKDB_URL"].replace("ssdb_", "ssdb_wrong"), **OPTIONS), ssdiskdb.errors.AuthenticationError))
        for protocol in (2, 3):
            redis_py(protocol)
        cleanup(db)

    failed = [r for r in results if not r[0]]
    for ok, name, why in results:
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  -- ' + why if why else ''}")
    print(f"\npython: {len(results) - len(failed)}/{len(results)} passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
