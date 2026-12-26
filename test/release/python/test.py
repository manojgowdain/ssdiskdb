"""Every feature through the published Python client. Run by ../run.mjs."""
import os, threading, time
from concurrent.futures import ThreadPoolExecutor
import ssdiskdb

T = os.environ["TRANSPORT"]; P = f"python-{T}:"
URL = f"ssdiskdb://{os.environ['PYTHON_KEY']}@localhost:{8971 if T == 'http' else 8972}/python-app"
db = ssdiskdb.connect(URL, transport=T)
def eq(a, b): assert a == b, f"expected {b!r}, got {a!r}"
def until(ok, s=8):
    end = time.time() + s
    while not ok():
        assert time.time() < end, "timed out"; time.sleep(.03)
def raises(fn, kind=ssdiskdb.SSDiskDBError):
    try: fn()
    except kind: return
    raise AssertionError(f"expected {kind.__name__}")
for k in db.keys(P + "*"): db.delete(k)
for q in ("jobs", "work", "retry"): db.queue(P + q).delete()

def strings():
    for v in ("text", 1.5, True, None, {"a": [1, "é😀"]}, b"\0\xff"): db.set(P + "v", v); eq(db.get(P + "v"), v)
    eq(db.get(P + "none"), None); eq(db.set(P + "s", "a", nx=True), True); eq(db.set(P + "s", "b", nx=True), False); eq(db.set(P + "zz", 1, xx=True), False)
    eq(db.set(P + "s", "b", get=True), "a"); eq(db.append(P + "s", "cd"), 3); eq(db.strlen(P + "s"), 3); eq(db.getset(P + "s", "x"), "bcd")
def cache():
    loads = []
    def cached():
        hit = db.get(P + "cache")
        if hit is None: loads.append(1); hit = {"v": 1}; db.set(P + "cache", hit, ttl_ms=400)
        return hit
    cached(); cached(); eq(len(loads), 1); time.sleep(.7); cached(); eq(len(loads), 2)
def expiry():
    k = P + "t"; db.set(k, 1, ttl_ms=60000); assert db.ttl(k) > 50000; db.set(k, 2, keep_ttl=True); assert db.ttl(k) > 50000
    eq(db.persist(k), True); eq(db.ttl(k), -1); eq(db.expire(k, 150), True); time.sleep(.4); eq(db.get(k), None); eq(db.ttl(k), -2)
def many():
    eq(db.mset({P + "m1": 1, P + "m2": 2}), 2); eq(db.mget([P + "m1", P + "m2", P + "no"]), [1, 2, None]); eq(db.msetnx({P + "m1": 9, P + "m3": 9}), False)
    db.batch([{"type": "set", "key": P + "m3", "value": 3}, {"type": "delete", "key": P + "m1"}]); eq(db.mget([P + "m1", P + "m3"]), [None, 3]); eq(db.mdelete([P + "m2", P + "m3"]), 2)
def keys():
    db.set(P + "k", 1); eq(db.type(P + "k"), "string"); db.rename(P + "k", P + "k2"); eq(db.exists(P + "k"), False); eq(list(db.scan_iter(match=P + "k*")), [P + "k2"]); eq(list(db.scan_values_iter(prefix=P + "k")), [(P + "k2", 1)]); eq(db.unlink(P + "k2"), True)
def counters():
    with ThreadPoolExecutor(8) as pool: list(pool.map(lambda _: db.incr(P + "c"), range(200)))
    eq(db.get(P + "c"), 200); eq(db.incrby(P + "c", 10), 210); eq(db.decr(P + "c"), 209); db.set(P + "word", "x"); raises(lambda: db.incr(P + "word"), ssdiskdb.OperationError)
def hashes():
    h = P + "h"; db.hmset(h, {"name": "Asha", "age": 30}); eq(db.hget(h, "name"), "Asha"); eq(db.hincrby(h, "age", 1), 31); eq(db.hgetall(h), {"name": "Asha", "age": 31}); eq(db.hlen(h), 2); eq(db.hdel(h, "age"), True); eq(db.hexists(h, "age"), False); eq(db.hmget(h, ["name", "no"]), ["Asha", None])
def lists():
    l = P + "l"; eq(db.rpush(l, "b", "c"), 2); db.lpush(l, "a"); eq(db.lrange(l, 0, -1), ["a", "b", "c"]); eq(db.lpop(l), "a"); eq(db.rpop(l), "c"); eq(db.lindex(l, 0), "b"); eq(db.llen(l), 1)
def sets():
    s = P + "set"; eq(db.sadd(s, "a", "b", "a"), 2); eq(db.sismember(s, "a"), True); eq(sorted(db.smembers(s)), ["a", "b"]); eq(db.srem(s, "a"), 1); eq(db.scard(s), 1)
def zsets():
    z = P + "z"; [db.zset(z, m, s) for m, s in (("asha", 10), ("ravi", 30), ("mina", 20))]
    eq(db.zrevrange(z, 0, 1, with_scores=True), [("ravi", 30), ("mina", 20)]); eq(db.zincrby(z, "asha", 25), 35); eq(db.zrevrank(z, "asha"), 0); eq(db.zrangebyscore(z, "(20", "+inf"), ["ravi", "asha"]); eq(db.zcount(z, 20, 30), 2); eq(db.zremrangebyscore(z, 0, 20), 1); eq(db.zcard(z), 2)
def json_docs():
    j = P + "j"; db.jsonset(j, {"user": {"name": "Asha", "tags": ["a"]}}); db.jsonset(j, "Ravi", "$.user.name"); eq(db.jsonget(j, "$.user.name"), "Ravi"); eq(db.jsondel(j, "$.user.tags"), True); eq(db.jsonget(j), {"user": {"name": "Ravi"}})
def streams():
    x = P + "x"; a = db.xadd(x, {"n": 1}); b = db.xadd(x, {"n": 2}); eq([e.fields["n"] for e in db.xrange(x)], [1, 2]); eq([e.id for e in db.xread({x: a})[x]], [b]); raises(lambda: db.xadd(x, {"n": 0}, id="1-1"))
def events():
    t = db.topic(P + "orders"); since = int(time.time() * 1000) - 5000; got = {"mail": [], "bill": []}
    ws = [t.group(g).consume(lambda e, g=g: got[g].append(e.fields["id"]), block=200) for g in got]
    until(lambda: len(t.groups()) == 2); [t.publish({"id": i}) for i in (1, 2, 3)]; until(lambda: all(len(v) == 3 for v in got.values())); eq(got, {"mail": [1, 2, 3], "bill": [1, 2, 3]})
    [w.stop() for w in ws]; eq(t.group("mail").pending()["count"], 0); eq(len(t.replay(since)), 3); eq(t.length(), 3)
def pubsub():
    eq(db.request("ping", "python"), b"pong python"); eq(db.publish("ping", "hi"), 1); eq(db.publish(P + "nobody", "hi"), 0)
def queue_work():
    q = db.queue(P + "work"); done = []; guard = threading.Lock()
    def handle(job, *_):
        with guard: done.append(job["data"]["n"])
        return {"ok": job["data"]["n"]}
    w = q.process(handle, concurrency=4, block=200); ids = [q.add({"n": n}) for n in range(40)]; until(lambda: q.counts()["completed"] == 40, 20); w.stop(); eq(sorted(done), list(range(40))); eq(q.get(ids[7])["result"], {"ok": 7})
def queue_rules():
    r = db.queue(P + "retry"); i = r.add("x", attempts=2); r.reserve("w"); eq(r.fail(i, "boom"), "waiting"); r.reserve("w"); eq(r.fail(i, "boom"), "dead"); eq(r.get(i)["error"], "boom"); eq(r.retry(i), True)
    q = db.queue(P + "jobs"); q.add("low", priority=9); q.add("high", priority=1); q.add("later", delay=400); [q.add("once", job_id="same", priority=5) for _ in "ab"]
    eq([j["data"] for j in q.reserve("w", count=9)], ["high", "once", "low"]); time.sleep(.6); q.pause(); eq(q.reserve("w"), []); q.resume(); eq([j["data"] for j in q.reserve("w")], ["later"])
def locks():
    a, b = db.lock(P + "lock", ttl=300), db.lock(P + "lock", ttl=5000); first = a.acquire(); assert first; eq(b.acquire(), None); second = b.acquire(3000); assert second["token"] > first["token"]; eq(a.is_valid(first["token"]), False); eq(b.release(), True)
    eq(sum(bool(db.lock(P + "sem", limit=2, ttl=3000).acquire()) for _ in range(3)), 2)
    with db.with_lock(P + "wl"): eq(db.lock(P + "wl").acquire(), None)
    assert db.lock(P + "wl").acquire()
def leader():
    a = db.elect_leader(P + "lead", ttl=600); until(lambda: a.is_leader); b = db.elect_leader(P + "lead", ttl=600); time.sleep(.4); eq(b.is_leader, False); a.stop(); until(lambda: b.is_leader); b.stop()
def transactions():
    s, n = P + "stock", P + "sold"; db.set(s, 1); buy = lambda _: db.atomic([{"type": "set", "key": s, "value": 0}, {"type": "incr", "key": n, "by": 1}], checks=[{"key": s, "equals": 1}]).ok
    with ThreadPoolExecutor(4) as pool: eq(sum(pool.map(buy, range(4))), 1)
    eq(db.mget([s, n]), [0, 1]); eq(db.cas(s, 0, 5), True); eq(db.cas(s, 0, 6), False)
def rate_limit():
    r = [db.rate_limit(P + "rl", limit=3, period_ms=60000) for _ in range(5)]; eq([x.allowed for x in r], [True] * 3 + [False] * 2); assert r[4].retry_after > 0
def places():
    g = P + "g"; eq(db.geoadd(g, [(77.59, 12.97, "blr"), (72.87, 19.07, "bom")]), 2); assert 830 < db.geodist(g, "blr", "bom", "km") < 860; eq(db.geosearch(g, 77.6, 13, 50, "km"), ["blr"])
def bits():
    db.setbit(P + "b", 7, 1); db.setbit(P + "b", 100, 1); eq((db.getbit(P + "b", 7), db.bitcount(P + "b")), (1, 2)); db.pfadd(P + "u1", "a", "b"); db.pfadd(P + "u2", "b", "c"); eq(db.pfcount(P + "u1", P + "u2"), 3)
def big():
    db.set(P + "big", "x" * (1 << 20)); eq(len(db.get(P + "big")), 1 << 20); db.delete(P + "big")
def safety():
    raises(lambda: ssdiskdb.connect(URL.replace(os.environ["PYTHON_KEY"][:9], "ssdb_0000"), transport=T), ssdiskdb.AuthenticationError); eq(db.get(f"node-{T}:kept"), None)

tests = [strings, cache, expiry, many, keys, counters, hashes, lists, sets, zsets, json_docs, streams, events, pubsub, queue_work, queue_rules, locks, leader, transactions, rate_limit, places, bits, big, safety]
failed = 0
for t in tests:
    try: t(); print("PASS", t.__name__)
    except Exception as e: failed += 1; print("FAIL", t.__name__, "--", type(e).__name__, str(e)[:300].replace("\n", " "))
db.set(P + "kept", {"from": "python"}); db.close(); print(f"{len(tests) - failed}/{len(tests)}"); raise SystemExit(bool(failed))
