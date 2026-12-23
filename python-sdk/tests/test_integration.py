"""Tests against a real server; see conftest.py."""

from __future__ import annotations

import asyncio
import os
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest

from ssdiskdb import MISSING, AuthenticationError, OperationError, SSDiskDB, SSDiskDBConnectionError, SSDiskDBError, connect


#: Queues, consumer groups, locks and Pub/Sub came with the 1.0 engine: the 0.x Node.js server has none of them.
needs_1_0 = pytest.mark.skipif(
    bool(os.environ.get("SSDISKDB_CLI"))
    and not any(os.environ.get(name) for name in ("SSDISKDB_SERVER", "SSDISKDB_TEST_URL", "SSDISKDB_TEST_GRPC_URL")),
    reason="needs the 1.0 engine",
)


def test_connect_checks_the_api_key(server_url):
    with connect(server_url) as db:
        db.heartbeat()
        assert db.stats()["uptimeMs"] > 0
    key = server_url.split("//")[1].split("@")[0]
    with pytest.raises(AuthenticationError):
        connect(server_url.replace(key, "wrong"))
    with pytest.raises(AuthenticationError):
        SSDiskDB.from_url(server_url.replace(key, "wrong")).get("k")


@pytest.mark.parametrize(
    "value",
    [
        None, True, 42, -1.25, 1e300, "", "text", "null", "héllo 🚀 \x00 \ud83d", [], {}, b"", bytes(range(256)),
        {"nested": [1, {"deep": None}]}, {"$ssdb": "undefined"}, {"$ssdb": {"$ssdb": "buffer", "base64": "AA=="}}, {"__proto__": 1},
    ],
)  # fmt: skip
def test_values_round_trip(db, value):
    assert db.set("k", value) is True
    assert db.get("k") == value
    db.hset("h", "f", value)
    assert db.hget("h", "f") == value
    assert db.getset("k", 1) == value


def test_large_unicode_value(db):
    value = "".join(random.choice("aé漢🚀") for _ in range(300_000))
    db.set("k", value)
    assert db.get("k") == value


def test_set_options(db):
    assert db.set("k", 1, xx=True) is False
    assert db.set("k", 1, nx=True, ttl_ms=60_000) is True
    assert db.set("k", 2, nx=True) is False
    assert db.set("k", 2, keep_ttl=True, get=True) == 1
    assert 0 < db.ttl("k") <= 60_000
    assert db.set("k", 3)
    assert db.ttl("k") == -1
    with pytest.raises(OperationError) as caught:
        db.set("k", 1, nx=True, xx=True)
    assert caught.value.status == 400
    assert db.setnx("k", 1) is False
    assert db.setnx("n", 1, ttl_ms=timedelta(minutes=1)) is True


def test_strings_and_expiry(db):
    assert db.get("missing") is None
    assert db.exists("missing") is False
    assert db.ttl("missing") == -2
    assert db.append("s", "é") == 2
    assert db.strlen("s") == 2
    assert db.expire("s", timedelta(hours=1)) and db.pexpire("s", 5000)
    assert 0 < db.pttl("s") <= 5000
    assert db.persist("s") is True and db.persist("s") is False
    assert db.expireat("s", datetime.now(timezone.utc) + timedelta(seconds=30))
    assert 0 < db.ttl("s") <= 30_000
    db.set("short", 1, ttl_ms=20)
    time.sleep(0.05)
    assert db.get("short") is None
    assert db.type("s") == "string" and db.type("missing") == "none"
    db.rename("s", "t")
    assert db.renamenx("t", "u") is True
    with pytest.raises(OperationError, match="no such key"):
        db.rename("missing", "x")
    assert db.delete("u", type="hash") is False
    assert db.delete("u") is True and db.unlink("u") is False


def test_listing_and_bulk(db):
    assert db.randomkey() is None
    assert db.mset({f"user:{i:03}": i for i in range(250)}) == 250
    db.hset("user:hash", "f", 1)
    assert db.dbsize() == 251
    assert db.randomkey().startswith("user:")
    assert sorted(db.keys("user:00?")) == [f"user:00{i}" for i in range(10)]
    assert len(list(db.scan_iter(match="user:*", count=40))) == 251
    assert list(db.scan_iter(type="hash")) == ["user:hash"]
    assert [value for _, value in db.scan_values_iter(prefix="user:", limit=40)] == list(range(250))
    page = db.scan(prefix="user:", limit=2)
    assert page.entries == [("user:000", 0), ("user:001", 1)] and page.cursor
    assert db.mget(["user:001", "missing"]) == [1, None]
    assert db.msetnx({"user:001": 5, "new": 5}) is False
    assert db.msetnx([("new", 5)], ttl_ms=1000) is True
    assert db.batch([{"type": "set", "key": "b", "value": b"x", "ttl_ms": 9000}, {"type": "delete", "key": "new"}]) == 2
    assert db.ttl("b") > 0 and db.get("new") is None
    assert db.mdelete(["user:001", "missing"]) == 2
    assert len(db.get_all_keys()) == 251
    first = db.get_all_keys_page(limit=1, type="string")
    assert first.entries[0].key == "s:b" and first.entries[0].value == b"x" and first.entries[0].expires_at
    assert db.get_all_keys_page(cursor=first.cursor, limit=500).entries[0].key == "s:user:000"
    db.flushall()
    assert db.dbsize() == 0


def test_counters(db):
    assert (db.incr("c"), db.incrby("c", 5), db.decr("c"), db.decrby("c", 2)) == (1, 6, 5, 3)
    db.set("text", "x")
    with pytest.raises(OperationError, match="not an integer"):
        db.incr("text")


def test_hashes(db):
    assert db.hmset("h", {"a": 1, "b": b"2"}, ttl_ms=60_000) == 2
    assert db.hgetall("h") == {"a": 1, "b": b"2"}
    assert db.hmget("h", ["b", "zz"]) == [b"2", None]
    assert db.hkeys("h") == ["a", "b"] and db.hvals("h") == [1, b"2"] and db.hlen("h") == 2
    assert db.hincrby("h", "a", 4) == 5
    assert db.hexists("h", "a") and not db.hexists("h", "zz")
    assert db.hdel("h", "a") is True and db.hdel("h", "a") is False
    assert db.hgetall("missing") == {}


def test_sorted_sets(db):
    for member, score in (("a", 1), ("b", 2.5), ("c", 3)):
        db.zset("z", member, score)
    assert db.zrange("z", 0, -1) == ["a", "b", "c"]
    assert db.zrange("z", 1, 1, with_scores=True) == [("b", 2.5)]
    assert db.zrevrange("z", 0, 0, with_scores=True) == [("c", 3.0)]
    assert db.zrangebyscore("z", "(1", "+inf") == ["b", "c"]
    assert db.zrangebyscore("z", "-inf", "+inf", offset=1, count=1, with_scores=True) == [("b", 2.5)]
    assert db.zrevrangebyscore("z", "+inf", 2) == ["c", "b"]
    assert (db.zget("z", "b"), db.zscore("z", "b"), db.zscore("z", "x")) == (2.5, 2.5, None)
    assert (db.zrank("z", "a"), db.zrevrank("z", "a"), db.zrank("z", "x")) == (0, 2, None)
    assert db.zcard("z") == 3 and db.zcount("z", 1, "(3") == 2
    assert db.zincrby("z", "a", 0.5) == 1.5
    assert db.zrem("z", "a") is True and db.zdel("z", "a") is False
    assert db.zremrangebyscore("z", "-inf", "+inf") == 2


def test_atomic_and_cas(db):
    db.set("stock", 5)
    done = db.atomic(
        [
            {"type": "incr", "key": "stock", "by": -1},
            {"type": "set", "key": "order", "value": {"n": 1}, "ttl_ms": timedelta(seconds=9)},
            {"type": "hset", "key": "h", "field": "f", "value": 1},
            {"type": "hincrby", "key": "h", "field": "f"},
        ],
        checks=[{"key": "stock", "equals": 5}, {"key": "order", "exists": False}],
    )
    assert done == (True, [4, 1, 1, 2], None)
    assert 0 < db.ttl("order") <= 9000
    refused = db.atomic([{"type": "delete", "key": "stock"}], checks=[{"key": "order", "exists": False}])
    assert refused == (False, [], 0) and db.get("stock") == 4

    assert db.cas("v", None, 1) is False
    assert db.cas("v", MISSING, None) is True
    assert db.cas("v", MISSING, 1) is False
    assert db.cas("v", None, b"1", ttl_ms=5000) is True
    assert db.cas("v", b"1", 2) is True


def test_lists_and_sets(db):
    assert db.rpush("l", 1, {"a": 2}) == 2
    assert db.lpush("l", "x", "y") == 4
    assert db.lrange("l", 0, -1) == ["y", "x", 1, {"a": 2}]
    assert db.llen("l") == 4 and db.lindex("l", -1) == {"a": 2} and db.lindex("l", 9) is None
    assert db.lpop("l") == "y" and db.rpop("l") == {"a": 2} and db.lpop("missing") is None
    assert db.sadd("s", "a", "b", [1]) == 3 and db.sadd("s", "a") == 0
    assert db.smembers("s") == ["a", "b", [1]]
    assert db.sismember("s", [1]) and not db.sismember("s", "z")
    assert db.scard("s") == 3 and db.srem("s", "a", "z") == 1


def test_bits_and_exact_sets(db):
    assert db.setbit("a", 0, 1) == 0 and db.getbit("a", 0) == 1 and db.bitcount("a") == 1
    db.set("b", b"\x01")
    assert db.bitop("OR", "c", "a", "b") == 1
    assert db.get("c") == b"\x81"
    assert db.bitfield("a", [("GET", 0), ("SET", 1, 1), ("INCRBY", 2, 1)]) == [1, 0, 1]
    assert db.pfadd("p", 1, 2) is True and db.pfadd("p", 1) is False
    db.pfadd("q", 2, 3)
    assert db.pfcount("p", "q") == 3 and db.pfmerge("r", "p", "q") == 3


def test_geo(db):
    assert db.geoadd("g", [(77.59, 12.97, "bengaluru"), (80.27, 13.08, "chennai")]) == 2
    assert db.geodist("g", "bengaluru", "chennai", "km") == pytest.approx(290, abs=5)
    assert db.geodist("g", "bengaluru", "nowhere") is None
    assert db.geosearch("g", 77.6, 12.9, 50, "km") == ["bengaluru"]


def test_streams(db):
    assert db.xadd("x", {"n": 1}, id="1-1") == "1-1"
    later = db.xadd("x", {"n": 2})
    assert [entry.id for entry in db.xrange("x")] == ["1-1", later]
    assert db.xrange("x", count=1) == [("1-1", {"n": 1})]
    assert db.xread({"x": "1-1", "missing": "0"}, count=5) == {"x": [(later, {"n": 2})]}
    with pytest.raises(OperationError, match="equal or smaller"):
        db.xadd("x", {}, id="1-1")


def test_json(db):
    db.jsonset("j", {"a": {"b": [1, 2]}})
    db.jsonset("j", "new", "$.a.c")
    assert db.jsonget("j", "$.a.b.1") == 2 and db.jsonget("j", "$.x") is None
    assert db.jsondel("j", "$.a.b") is True and db.jsonget("j") == {"a": {"c": "new"}}
    assert db.jsondel("j") is True and db.jsonget("j") is None


def test_execute(db):
    db.execute("set", "k", 1)
    assert db.execute("get", "k") == 1
    for action in ("multi", "publish", "backup", "constructor"):
        with pytest.raises(OperationError, match="Unknown operation"):
            db.execute(action)


def test_many_threads_share_one_client(db):
    barrier = threading.Barrier(16)

    def work(number):
        barrier.wait()
        for _ in range(50):
            db.incr("shared")
            db.set(f"own:{number}", number)
            assert db.get(f"own:{number}") == number

    with ThreadPoolExecutor(16) as pool:
        list(pool.map(work, range(16)))
    assert db.get("shared") == 800


def test_a_connection_the_server_closed_while_idle(db):
    db.set("k", 1)
    time.sleep(7)  # Node.js closes idle connections after 5 seconds
    assert db.incr("k") == 2


def test_server_version(server_url):
    with SSDiskDB(server_url) as db:
        assert db.server_version is None
        db.handshake()
        # A 0.x server does not send it.
        assert db.server_version is None or db.server_version.startswith("1.")


def test_transport_option(server_urls):
    http, grpc = server_urls["http"], server_urls["grpc"]
    if not http or not grpc:
        pytest.skip("needs both transports")
    with connect(grpc, transport="grpc") as over_grpc, connect(http.replace("+http", ""), transport="http") as over_http:
        over_grpc.flush()
        over_grpc.set("k", b"\x00\xff")
        assert over_http.get("k") == b"\x00\xff"
    with pytest.raises(SSDiskDBConnectionError, match='transport="http"'):
        connect(http.replace("+http", ""))


def test_async_client(run_async):
    async def scenario(db):
        assert await db.set("k", b"v", ttl_ms=timedelta(minutes=1))
        assert await db.get("k") == b"v"
        await asyncio.gather(*(db.incr("n") for _ in range(50)))
        assert await db.get("n") == 50
        assert sorted([key async for key in db.scan_iter(count=1)]) == ["k", "n"]
        assert [entry async for entry in db.scan_values_iter(limit=1)] == [("k", b"v"), ("n", 50)]
        with pytest.raises(OperationError):
            await db.incr("k")

    run_async(scenario)


def test_namespaces_are_separate(db, server_url):
    if not server_url.endswith("/python-test"):
        pytest.skip("needs the server started by the tests")
    db.set("k", 1)
    with SSDiskDB(server_url.replace("/python-test", "/python-other")) as other:
        assert other.get("k") is None
        other.flush()
    assert db.get("k") == 1


def test_rate_limit(db):
    results = [db.rate_limit("rl:py", limit=3, period_ms=3000) for _ in range(4)]
    assert [result.allowed for result in results] == [True, True, True, False]
    assert results[2].remaining == 0
    assert 1 <= results[3].retry_after <= 1000
    with pytest.raises(OperationError):
        db.rate_limit("rl:py", limit=0, period_ms=3000)


@needs_1_0
def test_queue_process_acks_and_retries(db):
    queue = db.queue("py-jobs")
    queue.add({"n": 1})
    queue.add({"n": 2, "fail": True}, attempts=2)

    def handler(job):
        if job["data"].get("fail"):
            raise ValueError("boom")
        return {"doubled": job["data"]["n"] * 2}

    worker = queue.process(handler, concurrency=2, block=200)
    deadline = time.monotonic() + 10
    while queue.counts()["dead"] < 1 and time.monotonic() < deadline:
        time.sleep(0.05)
    worker.stop()
    assert queue.list("completed")[0]["result"] == {"doubled": 2}
    dead = queue.list("dead")[0]
    assert (dead["error"], dead["attemptsMade"]) == ("boom", 2)
    assert queue.delete()


@needs_1_0
def test_topic_group_consume_and_replay(db):
    topic = db.topic("py-orders")
    group = topic.group("billing")
    assert group.create() is True
    assert group.create() is False
    seen = []
    worker = group.consume(lambda entry: seen.append(entry.fields["n"]), block=200)
    first = topic.publish({"n": 1})
    topic.publish({"n": 2})
    deadline = time.monotonic() + 10
    while len(seen) < 2 and time.monotonic() < deadline:
        time.sleep(0.05)
    worker.stop()
    assert seen == [1, 2]
    assert group.pending()["count"] == 0
    assert [entry.fields["n"] for entry in topic.replay(int(first.split("-")[0]))] == [1, 2]


@needs_1_0
def test_locks_and_leader_election(db):
    order = []

    def work(who):
        with db.with_lock("py-lock", ttl=2000, wait=5000) as lease:
            order.append((who, lease["token"]))
            time.sleep(0.1)
            order.append((who, None))

    threads = [threading.Thread(target=work, args=(who,)) for who in "ab"]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert order[1][1] is None  # the second holder waited for the first
    assert order[2][1] > order[0][1]  # fencing tokens increase
    lock = db.lock("py-lock", ttl=1000)
    lease = lock.acquire()
    assert lock.is_valid(lease["token"]) and lock.release() and not lock.is_valid(lease["token"])

    one = db.elect_leader("py-leader", candidate="one", ttl=1500)
    two = db.elect_leader("py-leader", candidate="two", ttl=1500)
    assert one.is_leader and not two.is_leader
    one.stop()
    deadline = time.monotonic() + 5
    while not two.is_leader and time.monotonic() < deadline:
        time.sleep(0.05)
    assert two.is_leader
    two.stop()


@needs_1_0
def test_publish_and_request(db):
    assert db.publish("py.nobody", "hi") == 0
    with pytest.raises(SSDiskDBError):
        db.request("py.nobody", "ping", timeout_ms=200)
