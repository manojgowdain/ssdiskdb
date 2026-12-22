import io.github.manojgowdain.ssdiskdb.Check;
import io.github.manojgowdain.ssdiskdb.GeoMember;
import io.github.manojgowdain.ssdiskdb.GeoUnit;
import io.github.manojgowdain.ssdiskdb.Operation;
import io.github.manojgowdain.ssdiskdb.RateLimit;
import io.github.manojgowdain.ssdiskdb.RateLimitResult;
import io.github.manojgowdain.ssdiskdb.SSDiskDB;
import io.github.manojgowdain.ssdiskdb.SSDiskDBException;
import io.github.manojgowdain.ssdiskdb.ScanOptions;
import io.github.manojgowdain.ssdiskdb.ScoreRange;
import io.github.manojgowdain.ssdiskdb.ScoredMember;
import io.github.manojgowdain.ssdiskdb.SetOptions;
import io.github.manojgowdain.ssdiskdb.StreamEntry;
import io.github.manojgowdain.ssdiskdb.Value;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.TreeSet;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * SSDiskDB e2e for the Java client: the feature list of test/shared/suite.mjs, then isolation and
 * authentication. SSDISKDB_URL selects the transport.
 */
public final class E2e {
    private static final String P = "e2e:java:";
    private static final Duration MINUTE = Duration.ofMinutes(1);
    private static int passed;
    private static int failed;

    private interface Feature {
        void run() throws Exception;
    }

    private record User(String name) {}

    private static void check(String name, Feature feature) {
        try {
            feature.run();
            passed++;
            System.out.println("PASS  " + name);
        } catch (Exception | AssertionError e) {
            failed++;
            System.out.println("FAIL  " + name + "  -- " + e);
        }
    }

    private static void eq(String label, Object got, Object want) {
        if (!Objects.deepEquals(got, want)) {
            throw new AssertionError(label + ": expected " + want + ", got " + got);
        }
    }

    private static void refused(String label, Class<? extends Exception> type, Runnable call) {
        try {
            call.run();
        } catch (RuntimeException e) {
            eq(label, e.getClass(), type);
            return;
        }
        throw new AssertionError(label + ": not refused");
    }

    private static Optional<Value> some(Object value) {
        return Optional.of(Value.of(value));
    }

    private static void cleanup(SSDiskDB db) {
        db.keys(P + "*").forEach(db::del);
        eq("left", db.keys(P + "*").size(), 0);
    }

    private static void features(SSDiskDB db) {
        check("strings_ttl", () -> {
            db.set(P + "user:1", new User("Asha"), SetOptions.create().ttl(MINUTE));
            eq("get", db.get(P + "user:1", User.class), Optional.of(new User("Asha")));
            long left = db.ttl(P + "user:1").orElseThrow().toSeconds();
            eq("ttl ~1m", left > 50 && left <= 60, true);
            eq("persist", db.persist(P + "user:1"), true);
            eq("ttl after persist", db.ttl(P + "user:1"), Optional.of(SSDiskDB.NO_EXPIRY));
            eq("missing", db.get(P + "missing"), Optional.empty());
            eq("ttl missing", db.ttl(P + "missing"), Optional.empty());
            db.set(P + "bin", new byte[] {0, 1, -1});
            eq("bytes", db.get(P + "bin").orElseThrow().asBytes(), new byte[] {0, 1, -1});
            db.set(P + "short", "v", SetOptions.create().ttl(Duration.ofMillis(1200)));
            Thread.sleep(1500);
            eq("expired", db.exists(P + "short"), false);
            db.mset(Map.of(P + "m1", 1, P + "m2", "two"));
            eq("mget", db.mget(P + "m1", P + "m2", P + "mx"), List.of(some(1), some("two"), Optional.empty()));
            eq("type", db.type(P + "m1"), "string");
            eq("del", List.of(db.del(P + "m1"), db.del(P + "m1")), List.of(true, false));
        });
        check("counters", () -> eq("incr", List.of(db.incr(P + "views"), db.incrby(P + "views", 4)), List.of(1L, 5L)));
        check("hashes", () -> {
            db.hset(P + "profile", "role", "admin");
            db.hmset(P + "profile", Map.of("age", 30));
            eq("hgetall", db.hgetall(P + "profile"), Map.of("role", Value.of("admin"), "age", Value.of(30)));
        });
        check("lists", () -> {
            eq("rpush", db.rpush(P + "q", "a", "b"), 2L);
            eq("lpop", db.lpop(P + "q"), some("a"));
            eq("lrange", db.lrange(P + "q", 0, -1), List.of(Value.of("b")));
        });
        check("sets", () -> {
            eq("sadd", db.sadd(P + "s", "x", "y", "x"), 2L);
            TreeSet<String> members = new TreeSet<>();
            db.smembers(P + "s").forEach(member -> members.add(member.asString()));
            eq("smembers", members.toString(), "[x, y]");
        });
        check("sorted_sets", () -> {
            db.zset(P + "scores", "asha", 10);
            db.zset(P + "scores", "lin", 20);
            eq("zrevrange", db.zrevrangeWithScores(P + "scores", 0, 9), List.of(new ScoredMember("lin", 20), new ScoredMember("asha", 10)));
            eq("zrangebyscore", db.zrangebyscore(P + "scores", ScoreRange.of("(10", "+inf")), List.of("lin"));
        });
        check("json", () -> {
            db.jsonset(P + "doc", "$", Map.of("user", Map.of("name", "Asha")));
            eq("jsonget", db.jsonget(P + "doc", "$.user.name"), some("Asha"));
            eq("missing path", db.jsonget(P + "doc", "$.user.nope"), Optional.empty());
        });
        check("streams", () -> {
            String first = db.xadd(P + "x", Map.of("e", "a"));
            String second = db.xadd(P + "x", Map.of("e", "b"));
            eq("xrange", db.xrange(P + "x", "-", "+").size(), 2);
            eq("xread", db.xread(Map.of(P + "x", first), 10), Map.of(P + "x", List.of(new StreamEntry(second, Map.of("e", Value.of("b"))))));
        });
        check("geo", () -> {
            eq("geoadd", db.geoadd(P + "g", new GeoMember(77.5946, 12.9716, "blr"), new GeoMember(78.4867, 17.385, "hyd")), 2L);
            double distance = db.geodist(P + "g", "blr", "hyd", GeoUnit.KILOMETERS).orElseThrow();
            eq("geodist", distance > 480 && distance < 520, true);
            eq("geosearch", db.geosearch(P + "g", 77.6, 12.97, 50, GeoUnit.KILOMETERS), List.of("blr"));
        });
        check("bits", () -> {
            db.setbit(P + "bits", 7, true);
            db.setbit(P + "bits", 9, true);
            eq("bitcount", db.bitcount(P + "bits"), 2L);
            db.pfadd(P + "pf", 1, 2, 2);
            eq("pfcount", db.pfcount(P + "pf"), 2L);
        });
        check("atomic_cas", () -> {
            db.set(P + "stock", 5);
            var check = List.of(Check.equalTo(P + "stock", 5));
            eq("atomic", db.atomic(check, Operation.incr(P + "stock", -1), Operation.set(P + "order:1", "reserved")).ok(), true);
            eq("atomic refused", db.atomic(check, Operation.set(P + "order:1", "NO")).failedCheck().orElseThrow(), 0);
            eq("order", db.get(P + "order:1"), some("reserved"));
            eq("cas missing", db.cas(P + "version", null, 1), true);
            eq("cas 1->2", db.cas(P + "version", 1, 2), true);
            eq("cas stale", db.cas(P + "version", 1, 3), false);
        });
        check("rate_limit", () -> {
            StringBuilder seen = new StringBuilder();
            RateLimitResult last = null;
            for (int i = 0; i < 4; i++) {
                last = db.rateLimit(P + "rl", RateLimit.of(3, MINUTE));
                seen.append(last.allowed()).append(last.remaining()).append(' ');
            }
            eq("answers", seen.toString(), "true2 true1 true0 false0 ");
            long wait = last.retryAfter().orElseThrow().toMillis();
            eq("retryAfter", wait > 0 && wait <= 20_000, true);
            refused("limit 0", SSDiskDBException.Operation.class, () -> db.rateLimit(P + "rl", RateLimit.of(0, MINUTE)));
        });
        check("scan", () -> {
            for (int i = 0; i < 25; i++) {
                db.set(P + "scan:" + i, i);
            }
            int found = 0;
            for (String key : db.scanIter(ScanOptions.create().match(P + "scan:*").limit(10))) {
                found += key.startsWith(P + "scan:") ? 1 : 0;
            }
            eq("found", found, 25);
        });
        check("concurrent", () -> {
            var pool = Executors.newFixedThreadPool(20);
            List<Future<Long>> calls = new ArrayList<>();
            for (int i = 0; i < 400; i++) {
                calls.add(pool.submit(() -> db.incr(P + "n")));
            }
            for (Future<Long> call : calls) {
                call.get();
            }
            pool.shutdown();
            eq("total", db.get(P + "n"), some(400));
        });
        check("errors", () -> {
            db.set(P + "str", "abc");
            refused("incr of text", SSDiskDBException.Operation.class, () -> db.incr(P + "str"));
            refused("big integer", IllegalArgumentException.class, () -> db.set(P + "big", 1L << 60));
            refused("encryption URL", IllegalArgumentException.class, () -> SSDiskDB.connect("ssdiskdb+encry://k@127.0.0.1:8971/x"));
            refused("unreachable", SSDiskDBException.Connection.class, () -> SSDiskDB.connect("ssdiskdb://k@127.0.0.1:1/x"));
        });
    }

    public static void main(String[] args) {
        String url = System.getenv("SSDISKDB_URL");
        try (SSDiskDB db = SSDiskDB.connect(url)) {
            check("cleanup", () -> cleanup(db));
            features(db);
            check("authentication", () -> {
                refused("wrong key", SSDiskDBException.Authentication.class, () -> SSDiskDB.builder(url).apiKey("wrong").connect());
                refused("wrong server ID", SSDiskDBException.Authentication.class, () -> SSDiskDB.builder(url).serverId("nobody").connect());
            });
            String otherUrl = System.getenv("SSDISKDB_OTHER_URL");
            if (otherUrl == null || otherUrl.isEmpty()) {
                System.err.println("SSDISKDB_OTHER_URL not set, isolation check skipped");
            } else {
                check("isolation", () -> {
                    try (SSDiskDB other = SSDiskDB.connect(otherUrl)) {
                        db.set(P + "mine", "secret");
                        eq("get", other.get(P + "mine"), Optional.empty());
                        eq("keys", other.keys(P + "*"), List.of());
                        eq("del", other.del(P + "mine"), false);
                        eq("still there", db.get(P + "mine"), some("secret"));
                    }
                });
            }
            check("cleanup", () -> cleanup(db));
        } catch (SSDiskDBException e) {
            check("connect", () -> {
                throw e;
            });
        }
        System.out.printf("%njava: %d/%d passed%n", passed, passed + failed);
        if (failed > 0) {
            System.exit(1);
        }
    }
}
