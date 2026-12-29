package io.github.manojgowdain.ssdiskdb;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalDouble;
import java.util.OptionalInt;
import java.util.OptionalLong;
import java.util.TreeSet;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * Every operation against the server at SSDISKDB_TEST_URL, over the transport in
 * SSDISKDB_TEST_TRANSPORT if that is set. Deletes everything in that namespace.
 */
@EnabledIfEnvironmentVariable(named = "SSDISKDB_TEST_URL", matches = ".+")
class IntegrationTest {
    private static final Duration MINUTE = Duration.ofMinutes(1);
    private SSDiskDB db;

    private static SSDiskDB.Builder builder() {
        String transport = System.getenv("SSDISKDB_TEST_TRANSPORT");
        return SSDiskDB.builder(System.getenv("SSDISKDB_TEST_URL")).transport(transport == null ? null : Transport.valueOf(transport.toUpperCase()));
    }

    @BeforeEach
    void connect() {
        db = builder().connect();
        db.flush();
    }

    @AfterEach
    void close() {
        db.flushall();
        db.close();
    }

    private static Value v(Object object) {
        return Value.of(object);
    }

    private static Optional<Value> some(Object object) {
        return Optional.of(Value.of(object));
    }

    private static List<Value> values(Object... objects) {
        return Arrays.stream(objects).map(Value::of).toList();
    }

    record User(String name) {}

    @Test
    void storedValues() {
        assertTrue(db.serverVersion().isPresent());
        db.heartbeat();
        for (Object value : new Object[] {null, true, 42, (1L << 53) - 1, -1.5, 0.1, 1e300, "", "h\u00e9llo \ud83d\ude80", new byte[] {0, 1, -1}, List.of(),
            Map.of("a", Arrays.asList(1, null)), Map.of("$ssdb", "undefined"), "\u6f22".repeat(300_000)}) {
            db.set("k", value);
            assertEquals(some(value), db.get("k"));
        }
        db.set("user", new User("Asha"));
        assertEquals(new User("Asha"), db.get("user", User.class).orElseThrow());
        assertTrue(db.get("missing").isEmpty() && db.get("missing", User.class).isEmpty());

        assertTrue(db.set("k", 1, SetOptions.create().ttl(MINUTE)));
        assertFalse(db.set("k", 2, SetOptions.create().ifNotExists()));
        assertFalse(db.set("none", 2, SetOptions.create().ifExists()));
        assertTrue(db.set("k", 2, SetOptions.create().keepTtl()));
        assertTrue(db.ttl("k").orElseThrow().compareTo(MINUTE) <= 0);
        assertEquals(some(2), db.setGet("k", 3, SetOptions.create()));
        assertEquals(Optional.empty(), db.setGet("new", 3, SetOptions.create()));
        assertEquals(some(3), db.getset("k", 4));
        assertFalse(db.setnx("k", 5));
        assertTrue(db.setnx("k2", 5, MINUTE));
        assertEquals(3, db.append("text", "n\u00e9"));
        assertEquals(3, db.strlen("text"));
        assertEquals(List.of(1L, 6L, 5L, -2L), List.of(db.incr("n"), db.incrby("n", 5), db.decr("n"), db.decrby("n", 7)));
    }

    @Test
    void keys() throws Exception {
        assertEquals(Optional.empty(), db.randomkey());
        assertEquals(3, db.mset(Map.of("a", 1, "b", 2, "c", 3)));
        assertFalse(db.msetnx(Map.of("a", 9, "z", 9)));
        assertTrue(db.msetnx(Map.of("d", 4), MINUTE));
        assertEquals(List.of(some(1), Optional.empty()), db.mget("a", "missing"));
        assertTrue(db.randomkey().isPresent());
        assertEquals(4, db.keys("?").size());
        TreeSet<String> seen = new TreeSet<>();
        db.scanIter(ScanOptions.create().match("*").limit(1)).forEach(seen::add);
        assertEquals("[a, b, c, d]", seen.toString());
        Page<Entry> first = db.scan(ScanOptions.create().limit(3));
        assertEquals(new Entry("a", v(1), Optional.empty()), first.entries().get(0));
        Page<Entry> rest = db.scan(ScanOptions.create().limit(3).cursor(first.cursor().orElseThrow()));
        assertEquals("1 Optional.empty", rest.entries().size() + " " + rest.cursor());
        assertEquals(4, db.getAllKeys().size());
        Page<Entry> page = db.getAllKeysPage(ScanOptions.create().search(":d").type("string"));
        assertEquals("s:d", page.entries().get(0).key());
        assertTrue(page.entries().get(0).expiresAt().orElseThrow().isAfter(Instant.now()));

        assertTrue(db.expire("a", MINUTE) && db.pexpire("a", MINUTE) && db.persist("a") && !db.persist("a"));
        assertEquals(Optional.of(SSDiskDB.NO_EXPIRY), db.ttl("a"));
        assertEquals(Optional.empty(), db.pttl("missing"));
        assertTrue(db.expireat("a", Instant.now().plus(MINUTE)) && db.pttl("a").orElseThrow().compareTo(MINUTE) <= 0);
        assertFalse(db.expire("missing", MINUTE));
        db.rename("a", "e");
        assertTrue(!db.renamenx("e", "b") && db.renamenx("e", "a"));
        assertEquals("string none", db.type("a") + " " + db.type("e"));
        assertEquals(2, db.batch(Operation.set("f", "x"), Operation.delete("a")));
        assertTrue(db.exists("f") && !db.exists("a"));
        assertEquals(2, db.mdelete("b", "c"));
        assertTrue(db.del("d") && !db.unlink("d") && !db.del("f", "hash") && db.del("f", "string"));
        assertEquals(0, db.dbsize());
        db.set("short", 1, SetOptions.create().ttl(Duration.ofMillis(100)));
        Thread.sleep(300);
        assertTrue(db.get("short").isEmpty());
        assertFalse(db.stats().isEmpty());
    }

    @Test
    void hashesAndSortedSets() {
        db.hset("h", "a", 1, MINUTE);
        assertEquals(1, db.hmset("h", Map.of("b", new byte[] {7})));
        assertEquals(some(new byte[] {7}), db.hget("h", "b"));
        assertEquals(Optional.empty(), db.hget("h", "x"));
        assertEquals(Map.of("a", v(1), "b", v(new byte[] {7})), db.hgetall("h"));
        assertTrue(db.hgetall("missing").isEmpty());
        assertEquals(List.of(Optional.empty(), some(1)), db.hmget("h", "x", "a"));
        assertEquals(List.of("a", "b"), db.hkeys("h"));
        assertEquals(values(1, new byte[] {7}), db.hvals("h"));
        assertEquals(4, db.hincrby("h", "a", 3));
        assertTrue(db.hexists("h", "a") && db.hdel("h", "a") && !db.hdel("h", "a"));
        assertEquals(1, db.hlen("h"));

        db.zset("z", "a", 1);
        db.zset("z", "b", 2.5);
        db.zset("z", "c", 3, MINUTE);
        assertEquals(List.of("a", "b", "c"), db.zrange("z", 0, -1));
        assertEquals(List.of(new ScoredMember("a", 1)), db.zrangeWithScores("z", 0, 0));
        assertEquals(List.of("c", "b"), db.zrevrange("z", 0, 1));
        assertEquals(List.of(new ScoredMember("c", 3)), db.zrevrangeWithScores("z", 0, 0));
        assertEquals(List.of("b"), db.zrangebyscore("z", ScoreRange.ALL.page(1, 1)));
        assertEquals(List.of(new ScoredMember("a", 1)), db.zrangebyscoreWithScores("z", ScoreRange.of(1, "(2.5")));
        assertEquals(List.of("c", "b"), db.zrevrangebyscore("z", ScoreRange.of("(1", "+inf")));
        assertEquals(List.of(new ScoredMember("b", 2.5)), db.zrevrangebyscoreWithScores("z", ScoreRange.of(2.5, 2.5)));
        assertEquals(OptionalDouble.of(2.5), db.zget("z", "b"));
        assertEquals(OptionalDouble.empty(), db.zscore("z", "x"));
        assertEquals(List.of(OptionalLong.of(0), OptionalLong.of(2), OptionalLong.empty()), List.of(db.zrank("z", "a"), db.zrevrank("z", "a"), db.zrank("z", "x")));
        assertEquals("3 2", db.zcard("z") + " " + db.zcount("z", ScoreRange.of(2, 3)));
        assertEquals(1.5, db.zincrby("z", "a", 0.5));
        assertTrue(db.zdel("z", "a") && !db.zrem("z", "a"));
        assertEquals(2, db.zremrangebyscore("z", ScoreRange.ALL));
    }

    @Test
    void listsSetsAndBits() {
        assertEquals(2, db.rpush("l", "x", 1));
        assertEquals(4, db.lpush("l", "b", "a"));
        assertEquals(values("a", "b"), db.lrange("l", 0, 1));
        assertEquals(some(1), db.lindex("l", -1));
        assertEquals(Optional.empty(), db.lindex("l", 9));
        assertEquals(some("a"), db.lpop("l"));
        assertEquals(some(1), db.rpop("l"));
        assertEquals(2, db.llen("l"));
        assertEquals(Optional.empty(), db.lpop("missing"));

        assertEquals(2, db.sadd("s", "x", "y", "x"));
        assertEquals(1, db.srem("s", "y", "z"));
        assertEquals(values("x"), db.smembers("s"));
        assertTrue(db.sismember("s", "x") && !db.sismember("s", "y"));
        assertEquals(1, db.scard("s"));

        assertTrue(!db.setbit("bits", 7, true) && db.getbit("bits", 7));
        assertEquals(some(new byte[] {1}), db.get("bits"));
        assertEquals(1, db.bitcount("bits"));
        assertEquals(1, db.bitop("OR", "all", "bits", "missing"));
        assertEquals(List.of(1L, 0L, 1L), db.bitfield("bits", BitOperation.get(7), BitOperation.set(0, true), BitOperation.get(0)));
        assertTrue(db.pfadd("p", 1, 2) && !db.pfadd("p", 1) && db.pfadd("q", 2, 3));
        assertEquals("3 3", db.pfcount("p", "q") + " " + db.pfmerge("r", "p", "q"));
    }

    @Test
    void geoStreamsAndJson() {
        assertEquals(2, db.geoadd("g", new GeoMember(77.5946, 12.9716, "blr"), new GeoMember(78.4867, 17.385, "hyd")));
        assertEquals(500, db.geodist("g", "blr", "hyd", GeoUnit.KILOMETERS).orElseThrow(), 20);
        assertEquals(OptionalDouble.empty(), db.geodist("g", "blr", "x", GeoUnit.METERS));
        assertEquals(List.of("blr"), db.geosearch("g", 77.6, 12.97, 50, GeoUnit.MILES));

        assertEquals("1-1", db.xadd("x", "1-1", Map.of("n", 1)));
        String second = db.xadd("x", Map.of("n", 2));
        List<StreamEntry> all = List.of(new StreamEntry("1-1", Map.of("n", v(1))), new StreamEntry(second, Map.of("n", v(2))));
        assertEquals(all, db.xrange("x", "-", "+"));
        assertEquals(all.subList(0, 1), db.xrange("x", "-", "+", 1));
        assertEquals(Map.of("x", all.subList(1, 2)), db.xread(Map.of("x", "1-1", "none", "0"), 10));

        db.jsonset("j", "$", Map.of("a", Map.of("b", 1)));
        db.jsonset("j", "$.a.c", "new");
        assertEquals(some(Map.of("b", 1, "c", "new")), db.jsonget("j", "$.a"));
        assertEquals(Optional.empty(), db.jsonget("j", "$.x"));
        assertTrue(db.jsondel("j", "$.a.b") && db.jsondel("j", "$") && !db.jsondel("j", "$"));
    }

    @Test
    void conditionalWrites() {
        assertTrue(db.cas("v", null, 1) && !db.cas("v", null, 2) && db.cas("v", 1, 5, MINUTE));
        AtomicResult done = db.atomic(List.of(Check.equalTo("v", 5), Check.missing("h").field("f")),
                Operation.incr("v", -1), Operation.hset("h", "f", "x"), Operation.hincrby("h", "n", 2), Operation.hdel("h", "f"));
        assertTrue(done.ok() && done.failedCheck().isEmpty() && done.results().size() == 4);
        assertEquals(v(4), done.results().get(0));
        assertEquals(new AtomicResult(false, OptionalInt.of(1), List.of()), db.atomic(List.of(Check.exists("v"), Check.equalTo("v", 5)), Operation.delete("v")));

        RateLimit limit = RateLimit.of(3, Duration.ofSeconds(3));
        for (int remaining = 2; remaining >= 0; remaining--) {
            RateLimitResult answer = db.rateLimit("rl", limit);
            assertTrue(answer.allowed() && answer.remaining() == remaining && answer.retryAfter().orElseThrow().isZero());
        }
        RateLimitResult refused = db.rateLimit("rl", limit);
        assertTrue(!refused.allowed() && refused.retryAfter().orElseThrow().toMillis() <= 1000);
        assertEquals(some(4), db.execute("get", "v"));
    }

    @Test
    void manyThreads() throws Exception {
        List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < 16; i++) {
            threads.add(new Thread(() -> {
                for (int j = 0; j < 50; j++) {
                    db.incr("n");
                }
            }));
        }
        threads.forEach(Thread::start);
        for (Thread thread : threads) {
            thread.join();
        }
        assertEquals(some(800), db.get("n"));
    }

    @Test
    void errors() {
        db.set("text", "abc");
        assertEquals(400, assertThrows(SSDiskDBException.Operation.class, () -> db.incr("text")).status());
        assertEquals("rename", assertThrows(SSDiskDBException.Operation.class, () -> db.rename("missing", "x")).action());
        assertThrows(SSDiskDBException.Authentication.class, () -> builder().apiKey("wrong").connect());
        assertThrows(SSDiskDBException.Authentication.class, () -> builder().serverId("nobody").connect());
    }
}
