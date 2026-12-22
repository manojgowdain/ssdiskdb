"""SSDiskDB 0.5.0 e2e for the Python client (sync + asyncio) and redis-py.
Run: .venv/Scripts/python.exe -I run.py   (reads ../.env; variables already set win,
as when conformance/run.mjs runs it)"""
import asyncio, json, os, re, sys, time
from datetime import timedelta
from pathlib import Path

import redis
import ssdiskdb
from ssdiskdb import AsyncSSDiskDB, MISSING

HERE = Path(__file__).resolve().parent
_env_file = HERE.parent / ".env"
for line in (_env_file.read_text().splitlines() if _env_file.exists() else []):
    if "=" in line:
        k, v = line.split("=", 1)
        os.environ.setdefault(k, v)
KEY, SID = os.environ["SSDISKDB_API_KEY"], os.environ["SSDISKDB_SERVER_ID"]
URL = os.environ.get("SSDISKDB_URL") or f"ssdiskdb://{KEY}@127.0.0.1:8971/{SID}"
# conformance/run.mjs runs this once per transport. Clients before 1.0 know HTTP only.
TRANSPORT = os.environ.get("SSDISKDB_TRANSPORT") or "http"
V1 = int(ssdiskdb.__version__.split(".")[0]) >= 1
OPTIONS = {"transport": TRANSPORT} if V1 and URL.startswith("ssdiskdb://") else {}
GRPC_URL = os.environ.get("SSDISKDB_GRPC_URL") or f"ssdiskdb+grpc://{KEY}@127.0.0.1:8972/{SID}"
REDIS_SID_URL = os.environ.get("SSDISKDB_REDIS_URL") or f"redis://{SID}:{KEY}@127.0.0.1:6379"
# The main keyspace (the RESP listener password). Without it that check is skipped.
REDIS_MAIN_URL = os.environ.get("SSDISKDB_REDIS_MAIN_URL")
ALL, FAILS = {}, 0


class C:
    def __init__(self): self.f = []
    def eq(self, label, a, b):
        if a != b: self.f.append(f"{label}: expected {b!r}, got {a!r}")
    def ok(self, label, cond, a):
        if not cond: self.f.append(f"{label}: got {a!r}")
    def raises(self, label, fn, exc=ssdiskdb.SSDiskDBError):
        try:
            v = fn(); self.f.append(f"{label}: expected {exc.__name__}, got {v!r}")
        except exc as e:
            return e
        except Exception as e:
            self.f.append(f"{label}: expected {exc.__name__}, got {type(e).__name__}: {e}")


def suite(db, p):
    res = []
    def t(name, fn):
        c = C()
        try:
            fn(c); res.append({"feature": name, "ok": not c.f, "detail": "; ".join(c.f)})
        except Exception as e:
            res.append({"feature": name, "ok": False, "detail": f"threw {type(e).__name__}: {e}"})

    def strings(c):
        db.set(f"{p}s1", "hello")
        c.eq("get", db.get(f"{p}s1"), "hello")
        db.set(f"{p}obj", {"a": 1, "b": [True, None]})
        c.eq("get obj", db.get(f"{p}obj"), {"a": 1, "b": [True, None]})
        db.set(f"{p}bin", b"\x00\x01\xff")
        c.eq("bytes", db.get(f"{p}bin"), b"\x00\x01\xff")
        c.eq("missing", db.get(f"{p}missing"), None)
        c.eq("ttl none", db.ttl(f"{p}s1"), -1)
        c.eq("ttl missing", db.ttl(f"{p}missing"), -2)
        db.set(f"{p}short", "v", ttl_ms=1200)
        tl = db.ttl(f"{p}short"); c.ok("ttl remaining", 0 < tl <= 1200, tl)
        db.set(f"{p}td", "v", ttl_ms=timedelta(minutes=5))
        tl = db.ttl(f"{p}td"); c.ok("timedelta ttl", 290_000 < tl <= 300_000, tl)
        c.eq("expire", db.expire(f"{p}s1", 60_000), True)
        c.eq("persist", db.persist(f"{p}s1"), True)
        c.eq("ttl after persist", db.ttl(f"{p}s1"), -1)
        time.sleep(1.5)
        c.eq("expired", db.get(f"{p}short"), None)
        c.eq("expired exists", db.exists(f"{p}short"), False)
        db.mset({f"{p}m1": 1, f"{p}m2": 2})
        c.eq("mget", db.mget([f"{p}m1", f"{p}m2", f"{p}mx"]), [1, 2, None])
        c.eq("type", db.type(f"{p}s1"), "string")
        c.eq("delete", db.delete(f"{p}obj"), True)
        c.eq("delete missing", db.delete(f"{p}obj"), False)
    t("strings_ttl", strings)

    def counters(c):
        c.eq("incr", db.incr(f"{p}cnt"), 1)
        c.eq("incr 4", db.incr(f"{p}cnt", 4), 5)
        c.eq("decr", db.decr(f"{p}cnt", 2), 3)
    t("counters", counters)

    def hashes(c):
        db.hset(f"{p}h", "name", "Asha")
        c.eq("hget", db.hget(f"{p}h", "name"), "Asha")
        db.hmset(f"{p}h", {"role": "admin", "age": 30})
        c.eq("hgetall", db.hgetall(f"{p}h"), {"name": "Asha", "role": "admin", "age": 30})
        c.eq("hmget", db.hmget(f"{p}h", ["name", "nope"]), ["Asha", None])
        c.eq("hincrby", db.hincrby(f"{p}h", "age", 2), 32)
        c.eq("hlen", db.hlen(f"{p}h"), 3)
    t("hashes", hashes)

    def lists(c):
        c.eq("rpush", db.rpush(f"{p}q", "job-1", "job-2"), 2)
        c.eq("lpop", db.lpop(f"{p}q"), "job-1")
        c.eq("lrange", db.lrange(f"{p}q", 0, -1), ["job-2"])
    t("lists", lists)

    def sets(c):
        c.eq("sadd", db.sadd(f"{p}st", "x", "y", "x"), 2)
        c.eq("smembers", sorted(db.smembers(f"{p}st")), ["x", "y"])
        c.eq("sismember", db.sismember(f"{p}st", "x"), True)
    t("sets", sets)

    def zsets(c):
        db.zset(f"{p}z", "asha", 10); db.zset(f"{p}z", "lin", 20)
        c.eq("zrevrange ws (README)", db.zrevrange(f"{p}z", 0, 9, with_scores=True), [("lin", 20.0), ("asha", 10.0)])
        c.eq("zrangebyscore", db.zrangebyscore(f"{p}z", "(10", "+inf"), ["lin"])
        c.eq("zincrby", db.zincrby(f"{p}z", "asha", 15), 25.0)
        c.eq("zrank", db.zrank(f"{p}z", "asha"), 1)
    t("sorted_sets", zsets)

    def js(c):
        db.jsonset(f"{p}doc", {"user": {"name": "Asha"}})
        c.eq("jsonget (README)", db.jsonget(f"{p}doc", "$.user.name"), "Asha")
        db.jsonset(f"{p}doc", "Lin", "$.user.name")
        c.eq("jsonget whole", db.jsonget(f"{p}doc"), {"user": {"name": "Lin"}})
        c.eq("jsondel", db.jsondel(f"{p}doc", "$.user.name"), True)
    t("json", js)

    def streams(c):
        i1 = db.xadd(f"{p}x", {"e": "a"}); i2 = db.xadd(f"{p}x", {"e": "b"})
        c.eq("xrange", [e.fields["e"] for e in db.xrange(f"{p}x")], ["a", "b"])
        r = db.xread({f"{p}x": i1})
        c.eq("xread", [e.id for e in r.get(f"{p}x", [])], [i2])
    t("streams", streams)

    def geo(c):
        c.eq("geoadd", db.geoadd(f"{p}g", [(77.5946, 12.9716, "blr"), (78.4867, 17.385, "hyd")]), 2)
        d = db.geodist(f"{p}g", "blr", "hyd", "km"); c.ok("geodist", d and 480 < d < 520, d)
        c.eq("geosearch", db.geosearch(f"{p}g", 77.6, 12.97, 50, "km"), ["blr"])
    t("geo", geo)

    def atomic_cas(c):
        db.set(f"{p}stock", 5)
        r = db.atomic([{"type": "incr", "key": f"{p}stock", "by": -1}, {"type": "set", "key": f"{p}order:1", "value": "reserved"}],
                      checks=[{"key": f"{p}stock", "equals": 5}])
        c.eq("atomic ok (README)", r.ok, True)
        c.eq("stock", db.get(f"{p}stock"), 4)
        r = db.atomic([{"type": "set", "key": f"{p}order:1", "value": "NO"}], checks=[{"key": f"{p}stock", "equals": 5}])
        c.eq("atomic fail", (r.ok, r.failed_check), (False, 0))
        c.eq("cas MISSING", db.cas(f"{p}version", MISSING, 1), True)
        c.eq("cas 1->2", db.cas(f"{p}version", 1, 2), True)
        c.eq("cas stale", db.cas(f"{p}version", 1, 3), False)
    t("atomic_cas", atomic_cas)

    def rate_limit(c):
        r = [db.rate_limit(f"{p}rl", limit=3, period_ms=60_000) for _ in range(4)]
        c.eq("allowed", [x.allowed for x in r], [True, True, True, False])
        c.eq("remaining", [x.remaining for x in r], [2, 1, 0, 0])
        c.ok("retry_after", 0 < r[3].retry_after <= 20_000, r[3].retry_after)
        c.eq("type", db.type(f"{p}rl"), "ratelimit")
        c.raises("limit 0", lambda: db.rate_limit(f"{p}rl", limit=0, period_ms=1000))
    t("rate_limit", rate_limit)

    def scan(c):
        for i in range(25): db.set(f"{p}scan:{i:02}", i)
        c.eq("scan_iter", len(set(db.scan_iter(match=f"{p}scan:*", count=10))), 25)
        r = db.scan_keys(match=f"{p}scan:*", count=10)
        c.ok("scan_keys page", len(r.keys) <= 25 and isinstance(r.cursor, str), r)
    t("scan", scan)

    def errors(c):
        db.set(f"{p}str", "abc")
        e = c.raises("incr non-int", lambda: db.incr(f"{p}str"), ssdiskdb.OperationError)
        if e is not None: c.eq("status 400", e.status, 400)
        c.raises("big int", lambda: db.set(f"{p}big", 2**60), ValueError)
        c.raises("grpc url refused for http", lambda: ssdiskdb.SSDiskDB.from_url(GRPC_URL, **({"transport": "http"} if V1 else {})), ssdiskdb.ConfigurationError)
        c.raises("bad key", lambda: ssdiskdb.connect(URL.replace(KEY, "wrong"), **OPTIONS), ssdiskdb.AuthenticationError)
        c.raises("unreachable", lambda: ssdiskdb.connect(f"ssdiskdb://{KEY}@127.0.0.1:1/{SID}", connect_timeout=1, **OPTIONS), ssdiskdb.SSDiskDBConnectionError)
    t("errors", errors)
    return res


def cleanup(db, p):
    keys = list(db.scan_iter(match=f"{p}*"))
    for k in keys: db.delete(k)
    left = list(db.scan_iter(match=f"{p}*"))
    return {"feature": "cleanup", "ok": not left, "detail": json.dumps({"found": len(keys), "remaining": len(left)})}


def report(name, res):
    global FAILS
    ALL[name] = res
    n = sum(1 for r in res if r["ok"])
    print(f"\n[{name}] {n}/{len(res)} passed")
    for r in res: print(f"  {'PASS' if r['ok'] else 'FAIL'} {r['feature']}" + (f"  — {r['detail']}" if r["detail"] else ""))
    FAILS += sum(1 for r in res if not r["ok"])


# sync
with ssdiskdb.connect(URL, **OPTIONS) as db:
    p = "e2e:py-sync:"
    r = suite(db, p); r.append(cleanup(db, p)); report(f"python-sync-{TRANSPORT}", r)


# asyncio
async def amain():
    res = []
    p = "e2e:py-async:"
    async with await AsyncSSDiskDB.connect(URL, **OPTIONS) as db:
        try:
            await db.set(f"{p}k", 1)
            vals = await asyncio.gather(*(db.incr(f"{p}k") for _ in range(20)))
            res.append({"feature": "concurrent incr", "ok": sorted(vals) == list(range(2, 22)) and await db.get(f"{p}k") == 21, "detail": ""})
            await db.hset(f"{p}h", "a", 1)
            res.append({"feature": "hgetall", "ok": await db.hgetall(f"{p}h") == {"a": 1}, "detail": ""})
            keys = [k async for k in db.scan_iter(match=f"{p}*")]
            res.append({"feature": "async scan_iter", "ok": sorted(keys) == [f"{p}h", f"{p}k"], "detail": str(keys)})
            for k in keys: await db.delete(k)
            left = [k async for k in db.scan_iter(match=f"{p}*")]
            res.append({"feature": "cleanup", "ok": not left, "detail": ""})
        except Exception as e:
            res.append({"feature": "async", "ok": False, "detail": f"{type(e).__name__}: {e}"})
    return res
report(f"python-async-{TRANSPORT}", asyncio.run(amain()))

# redis-py, signed in as the server ID
res = []
p = "e2e:redis-py:"
try:
    r = redis.Redis.from_url(REDIS_SID_URL, decode_responses=True)
    def rt(name, fn):
        try:
            v = fn(); res.append({"feature": name, "ok": v is True, "detail": "" if v is True else repr(v)})
        except Exception as e:
            res.append({"feature": name, "ok": False, "detail": f"{type(e).__name__}: {e}"})
    rt("ping", lambda: r.ping())
    rt("set/get ex", lambda: r.set(f"{p}a", "1", ex=100) and r.get(f"{p}a") == "1" and 90 < r.ttl(f"{p}a") <= 100)
    rt("hash", lambda: r.hset(f"{p}h", mapping={"x": "1", "y": "2"}) == 2 and r.hgetall(f"{p}h") == {"x": "1", "y": "2"})
    rt("pipeline", lambda: r.pipeline().incr(f"{p}c").incr(f"{p}c").execute() == [1, 2])
    rt("transaction", lambda: r.pipeline(transaction=True).set(f"{p}t", "v").get(f"{p}t").execute() == [True, "v"])
    rt("zset", lambda: r.zadd(f"{p}z", {"a": 1, "b": 2}) == 2 and r.zrange(f"{p}z", 0, -1, withscores=True) == [("a", 1.0), ("b", 2.0)])
    rt("scan_iter", lambda: len(list(r.scan_iter(f"{p}*"))) == 5)
    def lock():
        try:
            with r.lock(f"{p}lock", timeout=5): return "lock worked (README says unsupported)"
        except redis.exceptions.ResponseError as e:
            return True  # documented: Lua not supported -> Lock unavailable
    rt("Lock unsupported (documented)", lock)
    if REDIS_MAIN_URL:
        rt("main keyspace isolated", lambda: redis.Redis.from_url(REDIS_MAIN_URL, decode_responses=True).get(f"{p}a") is None)
    def clean():
        ks = list(r.scan_iter(f"{p}*"))
        if ks: r.delete(*ks)
        return list(r.scan_iter(f"{p}*")) == []
    rt("cleanup", clean)
except Exception as e:
    res.append({"feature": "connect", "ok": False, "detail": f"{type(e).__name__}: {e}"})
report("redis-py", res)

(HERE.parent / "results" / f"python-{TRANSPORT}.json").write_text(json.dumps(ALL, indent=2, default=str))
print(f"\npython {sys.version.split()[0]}: {FAILS} failing feature(s)")
sys.exit(1 if FAILS else 0)
