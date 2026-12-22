package io.github.manojgowdain.ssdiskdb;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonParser;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** URL rules, values and options; no server. */
class UnitTest {
    private static String target(String url, Transport transport, String key, String id) {
        try {
            Target t = Target.parse(url, transport, key, id);
            return t.transport() + (t.secure() ? " tls " : " plain ") + t.address() + t.path() + " " + t.apiKey() + " " + t.serverId();
        } catch (IllegalArgumentException e) {
            return "error";
        }
    }

    @Test
    void urls() {
        String[][] plain = {
            {"ssdiskdb://k@db.example.com/app", "GRPC tls db.example.com:443 k app"},
            {"ssdiskdb://k@db.example.com:9000/app", "GRPC tls db.example.com:9000 k app"},
            {"ssdiskdb://k@localhost:8972/app", "GRPC plain localhost:8972 k app"},
            {"ssdiskdb://k@127.9.0.1:8972/::1", "GRPC plain 127.9.0.1:8972 k ::1"},
            {"ssdiskdb://k@[::1]:8972/app", "GRPC plain [::1]:8972 k app"},
            {"ssdiskdb://k@localhost/app", "GRPC tls localhost:443 k app"},
            {"ssdiskdb://k@10.0.0.5:8972/app?tls=false", "GRPC plain 10.0.0.5:8972 k app"},
            {"ssdiskdb://k@localhost:8972/app?tls=1", "GRPC tls localhost:8972 k app"},
            {"ssdiskdb://k%20@h/fe80::1%25eth0", "GRPC tls h:443 k%20 fe80::1%25eth0"},
            {"ssdiskdb+grpc://k@db.example.com/app", "GRPC plain db.example.com:8972 k app"},
            {"ssdiskdb+http://k@h/app", "HTTP plain h:8971 k app"},
            {"ssdiskdb+https://k@h/app", "HTTPS tls h:8971 k app"},
            {"http://h:8971", "error"},
            {"ssdiskdb://k@h/app?tls=maybe", "error"},
            {"ssdiskdb://k@h/app?pool=3", "error"},
            {"ssdiskdb://k@h/app?key=abc", "error"},
            {"ssdiskdb+encry://k@h/app", "error"},
            {"ssdiskdb://h/app", "error"},
            {"ssdiskdb://k@h", "error"},
            {"ssdiskdb://k@h/", "error"},
            {"ssdiskdb://k@h/a/b", "error"},
            {"ssdiskdb://k@h/a#b", "error"},
            {"ssdiskdb://@h/app", "error"},
            {"ssdiskdb://k@h:0/app", "error"},
            {"ssdiskdb://k@h:70000/app", "error"},
            {"ssdiskdb://k@h:/app", "error"},
            {"ssdiskdb://k@::1:80/app", "error"},
            {"ssdiskdb://k@h h/app", "error"},
            {"ssdiskdb://k\u00e9@h/app", "error"},
            {"redis://k@h/app", "error"},
            {"", "error"},
        };
        for (String[] test : plain) {
            assertEquals(test[1], target(test[0], null, null, null), test[0]);
        }
        assertEquals("HTTP plain h:80 k app", target("ssdiskdb://k@h/app", Transport.HTTP, null, null));
        assertEquals("HTTPS tls h:443 k app", target("ssdiskdb://k@h/app", Transport.HTTPS, null, null));
        assertEquals("HTTPS tls h:443/db k app", target("https://h/db/", null, "k", "app"));
        assertEquals("HTTP plain h:8971 k Local", target("http://h:8971", null, "k", null));
        assertEquals("GRPC tls h:443 other id", target("ssdiskdb://k@h/app", null, "other", "id"));
        assertEquals("error", target("ssdiskdb+http://k@h/app", Transport.GRPC, null, null));
        assertEquals("error", target("ssdiskdb://k@h/app?tls=true", Transport.HTTP, null, null));
    }

    @Test
    void secretsAreNotShown() {
        for (String url : List.of("ssdiskdb://secret@h", "ssdiskdb://secret@h:0/a", "ssdiskdb://secret@h/a?tls=x", "ssdiskdb://secret@h/a?key=x")) {
            var error = assertThrows(IllegalArgumentException.class, () -> SSDiskDB.builder(url).build());
            assertFalse(error.toString().contains("secret"), error.toString());
        }
        try (SSDiskDB db = SSDiskDB.builder("ssdiskdb://secret@localhost:1/a").build()) {
            assertEquals("SSDiskDB[GRPC localhost:1/a]", db.toString());
        }
        var builder = SSDiskDB.builder("ssdiskdb://k@localhost:1/a");
        assertThrows(IllegalArgumentException.class, () -> builder.rootCertificates("x".getBytes()));
        assertThrows(IllegalArgumentException.class, () -> builder.timeout(Duration.ZERO));
        builder.keyManagers();
        assertThrows(IllegalArgumentException.class, builder::build); // certificates without TLS
    }

    record User(String name, Integer age) {}

    @Test
    void valuesRoundTrip() {
        Map<Object, String> values = Map.ofEntries(
                Map.entry(true, "true"),
                Map.entry(42, "42"),
                Map.entry(5.0, "5"),
                Map.entry(1.5f, "1.5"),
                Map.entry(1e300, "1.0E300"),
                Map.entry(new BigDecimal("0.1"), "0.1"),
                Map.entry("h\u00e9\"<", "\"h\u00e9\\\"<\""),
                Map.entry(new byte[] {0, -1}, "{\"$ssdb\":\"buffer\",\"base64\":\"AP8=\"}"),
                Map.entry(Arrays.asList(null, 1), "[null,1]"),
                Map.entry(new int[] {1, 2}, "[1,2]"),
                Map.entry(new Object[] {"a", new byte[] {1}}, "[\"a\",{\"$ssdb\":\"buffer\",\"base64\":\"AQ==\"}]"),
                Map.entry(Map.of("$ssdb", "undefined"), "{\"$ssdb\":\"object\",\"value\":{\"$ssdb\":\"undefined\"}}"),
                Map.entry(new User("Asha", 30), "{\"name\":\"Asha\",\"age\":30}"),
                Map.entry(Transport.GRPC, "\"GRPC\""));
        values.forEach((object, wire) -> {
            Value value = Value.of(object);
            assertEquals(wire, value.toWire().toString());
            assertEquals(value, Value.fromWire(JsonParser.parseString(wire)));
            assertEquals(value.hashCode(), Value.fromWire(JsonParser.parseString(wire)).hashCode());
        });
        assertEquals("null", Value.of(null).toWire().toString());
        assertEquals(Value.NULL, Value.fromWire(Value.undefined()));
        for (Object refused : new Object[] {1L << 53, Long.MIN_VALUE, BigInteger.TEN.pow(30), Double.NaN, Float.POSITIVE_INFINITY,
            new BigDecimal("0.12345678901234567890123"), List.of(1L << 60)}) {
            assertThrows(IllegalArgumentException.class, () -> Value.of(refused), String.valueOf(refused));
        }
    }

    @Test
    void valuesConvert() {
        assertEquals(new User("Asha", 30), Value.of(Map.of("name", "Asha", "age", 30)).to(User.class));
        assertArrayEquals(new byte[] {1}, Value.of(new byte[] {1}).to(byte[].class));
        assertEquals("x", Value.of("x").to(String.class));
        assertNull(Value.NULL.to(User.class));
        assertThrows(IllegalArgumentException.class, () -> Value.of("text").to(User.class));
        assertThrows(IllegalStateException.class, () -> Value.of("text").asLong());
        assertThrows(IllegalStateException.class, () -> Value.NULL.asString());
        assertEquals(5.0, Value.of(5).asDouble());
        assertNotEquals(Value.of("5"), Value.of(5));
    }

    @Test
    void optionsAreEncoded() {
        assertEquals("{\"ttl\":1,\"nx\":true}", SetOptions.create().ttl(Duration.ofNanos(5)).ifNotExists().json().toString());
        assertEquals("{\"match\":\"a*\",\"count\":100}", ScanOptions.create().match("a*").keysJson().toString());
        assertEquals("{\"count\":5}", ScanOptions.create().limit(5).keysJson().toString());
        assertEquals("{\"offset\":2,\"count\":3,\"withScores\":true}", ScoreRange.ALL.page(2, 3).json(true).toString());
        assertEquals("{\"limit\":5,\"period\":1000,\"cost\":1}", RateLimit.of(5, Duration.ofSeconds(1)).json().toString());
        assertEquals("{\"key\":\"k\",\"exists\":false,\"field\":\"f\"}", Check.missing("k").field("f").json().toString());
        assertEquals("{\"operation\":\"GET\",\"offset\":3}", Value.of(BitOperation.get(3)).toWire().toString());
        assertTrue(Operation.set("k", 1).ttl(Duration.ofSeconds(1)).keepTtl().json().toString().endsWith("\"ttl\":1000,\"keepTtl\":true}"));
    }
}
