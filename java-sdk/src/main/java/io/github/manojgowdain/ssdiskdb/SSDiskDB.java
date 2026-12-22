package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalDouble;
import java.util.OptionalInt;
import java.util.OptionalLong;
import java.util.function.Function;
import javax.net.ssl.KeyManager;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;

/**
 * A client for one server and one server ID (namespace).
 *
 * <pre>{@code
 * try (SSDiskDB db = SSDiskDB.connect("ssdiskdb://<api-key>@localhost:8972/my-app")) {
 *     db.set("greeting", "hello");
 *     System.out.println(db.get("greeting").orElseThrow().asString());
 * }
 * }</pre>
 *
 * <p>A client may be used by many threads at once, and they share its connection: create one and keep
 * it. Calls wait for the answer. They fail with an {@link SSDiskDBException}; a value that cannot be
 * stored is an {@link IllegalArgumentException}.
 */
public final class SSDiskDB implements AutoCloseable {
    /** The time left of a key that never expires. */
    public static final Duration NO_EXPIRY = Duration.ofSeconds(Long.MAX_VALUE);

    private final Wire wire;
    private final Target target;
    private volatile String serverVersion = "";

    private SSDiskDB(Target target, Wire wire) {
        this.target = target;
        this.wire = wire;
    }

    /**
     * Connects over gRPC, and checks that the server accepts the API key.
     *
     * <p>The URL is {@code ssdiskdb://<api-key>@<host>[:<port>]/<server-id>}: TLS on port 443 if it has
     * no port, otherwise that port, with TLS unless the host is this computer. {@code ?tls=true} or
     * {@code ?tls=false} at the end overrides that.
     *
     * @param url the connection URL
     * @return the client
     */
    public static SSDiskDB connect(String url) {
        return builder(url).connect();
    }

    /**
     * Prepares a client with options, for example to use HTTP.
     *
     * @param url the connection URL; see {@link #connect}
     * @return the builder
     */
    public static Builder builder(String url) {
        return new Builder(url);
    }

    /** The options of a client. */
    public static final class Builder {
        private final String url;
        private Transport transport;
        private String apiKey;
        private String serverId;
        private Duration timeout = Duration.ofSeconds(30);
        private Duration connectTimeout = Duration.ofSeconds(5);
        private TrustManager[] trust;
        private KeyManager[] keys;

        private Builder(String url) {
            this.url = Objects.requireNonNull(url, "url");
        }

        /**
         * Selects the transport of an {@code ssdiskdb://} URL.
         *
         * @param transport gRPC unless set
         * @return this
         */
        public Builder transport(Transport transport) {
            this.transport = transport;
            return this;
        }

        /**
         * Replaces the API key in the URL.
         *
         * @param apiKey the API key
         * @return this
         */
        public Builder apiKey(String apiKey) {
            this.apiKey = apiKey;
            return this;
        }

        /**
         * Replaces the server ID in the URL.
         *
         * @param serverId the server ID
         * @return this
         */
        public Builder serverId(String serverId) {
            this.serverId = serverId;
            return this;
        }

        /**
         * Limits the time of each call.
         *
         * @param timeout the time, 30 seconds unless set; null for no limit
         * @return this
         */
        public Builder timeout(Duration timeout) {
            this.timeout = positive(timeout);
            return this;
        }

        /**
         * Limits the time of opening a connection.
         *
         * @param timeout the time, 5 seconds unless set
         * @return this
         */
        public Builder connectTimeout(Duration timeout) {
            this.connectTimeout = positive(Objects.requireNonNull(timeout, "timeout"));
            return this;
        }

        private static Duration positive(Duration timeout) {
            if (timeout != null && timeout.toMillis() <= 0) {
                throw new IllegalArgumentException("a timeout must be at least a millisecond");
            }
            return timeout;
        }

        /**
         * Trusts these certificates instead of the JVM's, for a private certificate authority.
         *
         * @param pem one or more certificates in PEM form
         * @return this
         */
        public Builder rootCertificates(byte[] pem) {
            try {
                KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
                store.load(null, null);
                for (Certificate certificate : CertificateFactory.getInstance("X.509").generateCertificates(new ByteArrayInputStream(pem))) {
                    store.setCertificateEntry("root-" + store.size(), certificate);
                }
                if (store.size() == 0) {
                    throw new IllegalArgumentException("no certificate in the PEM");
                }
                TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
                factory.init(store);
                trust = factory.getTrustManagers();
            } catch (GeneralSecurityException | java.io.IOException e) {
                throw new IllegalArgumentException("invalid certificate: " + e.getMessage(), e);
            }
            return this;
        }

        /**
         * Presents a client certificate to the server.
         *
         * @param keys the key managers, from a {@link javax.net.ssl.KeyManagerFactory}
         * @return this
         */
        public Builder keyManagers(KeyManager... keys) {
            this.keys = keys.clone();
            return this;
        }

        /**
         * Creates the client without contacting the server; the first call does.
         *
         * @return the client
         * @throws IllegalArgumentException if the URL or an option is wrong
         */
        public SSDiskDB build() {
            Target target = Target.parse(url, transport, apiKey, serverId);
            if (!target.secure() && (trust != null || keys != null)) {
                throw new IllegalArgumentException("certificates need TLS: add ?tls=true to the connection URL, or use HTTPS");
            }
            Wire wire = target.transport() == Transport.GRPC
                    ? new GrpcWire(target, timeout, connectTimeout, trust, keys)
                    : new HttpWire(target, timeout, connectTimeout, trust, keys);
            return new SSDiskDB(target, wire);
        }

        /**
         * Creates the client, and checks that the server is reachable and accepts the API key.
         *
         * @return the client
         * @throws IllegalArgumentException if the URL or an option is wrong
         * @throws SSDiskDBException if the server cannot be reached or refuses the API key
         */
        public SSDiskDB connect() {
            SSDiskDB db = build();
            try {
                db.handshake();
            } catch (RuntimeException e) {
                db.close();
                throw e;
            }
            return db;
        }
    }

    /** Checks that the server is reachable and accepts the API key and server ID. */
    public void handshake() {
        serverVersion = wire.handshake();
    }

    /** Marks this client as active in the server's dashboard. Nothing else depends on it. */
    public void heartbeat() {
        wire.heartbeat();
    }

    /**
     * The server's version, known after connecting.
     *
     * @return the version; empty before that, and with a server older than 1.0
     */
    public Optional<String> serverVersion() {
        return serverVersion.isEmpty() ? Optional.empty() : Optional.of(serverVersion);
    }

    /** Closes the connection. Calls still waiting for an answer fail, and so does every later call. */
    @Override
    public void close() {
        wire.close();
    }

    /** The address and server ID, without the API key. */
    @Override
    public String toString() {
        return "SSDiskDB[" + target + "]";
    }

    private JsonElement read(String action, Object... args) {
        return call(false, action, args);
    }

    private JsonElement write(String action, Object... args) {
        return call(true, action, args);
    }

    private JsonElement call(boolean write, String action, Object... args) {
        JsonArray array = new JsonArray();
        for (Object arg : args) {
            array.add(arg instanceof JsonElement json ? json : Value.of(arg).toWire());
        }
        if (!StandardCharsets.UTF_8.newEncoder().canEncode(array.toString())) {
            throw new IllegalArgumentException("text with an unpaired surrogate cannot be stored; store it as bytes");
        }
        return wire.call(write, action, array);
    }

    /** Milliseconds, with a positive duration below one rounded up, because 0 would expire a key at once. */
    static long milliseconds(Duration duration) {
        long whole = duration.toMillis();
        return whole == 0 && !duration.isZero() && !duration.isNegative() ? 1 : whole;
    }

    private static JsonObject expiry(Duration ttl) {
        JsonObject options = new JsonObject();
        if (ttl != null) {
            options.addProperty("ttl", milliseconds(ttl));
        }
        return options;
    }

    private static JsonArray entries(Map<String, ?> values, Duration ttl) {
        JsonArray entries = new JsonArray();
        values.forEach((key, value) -> {
            JsonObject entry = expiry(ttl);
            entry.addProperty("key", key);
            entry.add("value", Value.of(value).toWire());
            entries.add(entry);
        });
        return entries;
    }

    private static <T> JsonArray array(List<T> items, Function<T, JsonObject> json) {
        JsonArray array = new JsonArray();
        items.forEach(item -> array.add(json.apply(item)));
        return array;
    }

    /** Some writes answer 1 or 0. */
    private static boolean bool(JsonElement json) {
        var primitive = json.getAsJsonPrimitive();
        return primitive.isBoolean() ? primitive.getAsBoolean() : primitive.getAsDouble() != 0;
    }

    private static Optional<Value> optional(JsonElement json) {
        return Value.isUndefined(json) ? Optional.empty() : Optional.of(Value.fromWire(json));
    }

    private static <T> List<T> list(JsonElement json, Function<JsonElement, T> read) {
        List<T> list = new ArrayList<>();
        json.getAsJsonArray().forEach(item -> list.add(read.apply(item)));
        return Collections.unmodifiableList(list);
    }

    private static List<String> strings(JsonElement json) {
        return list(json, JsonElement::getAsString);
    }

    private static Optional<Duration> remaining(JsonElement json) {
        long left = json.getAsLong();
        return left == -2 ? Optional.empty() : Optional.of(left < 0 ? NO_EXPIRY : Duration.ofMillis(left));
    }

    private static ScoredMember scored(JsonElement json) {
        JsonObject object = json.getAsJsonObject();
        return new ScoredMember(object.get("member").getAsString(), object.get("score").getAsDouble());
    }

    private static StreamEntry streamEntry(JsonElement json) {
        JsonObject object = json.getAsJsonObject();
        return new StreamEntry(object.get("id").getAsString(), Value.fromWire(object.get("fields")).asMap());
    }

    private static Entry entry(JsonElement json) {
        JsonObject object = json.getAsJsonObject();
        JsonElement expires = object.get("expiresAt");
        boolean known = expires != null && expires.isJsonPrimitive();
        return new Entry(
                object.get("key").getAsString(),
                Value.fromWire(object.get("value")),
                known ? Optional.of(Instant.ofEpochMilli(expires.getAsLong())) : Optional.empty());
    }

    private static Page<Entry> page(JsonElement json) {
        JsonObject object = json.getAsJsonObject();
        JsonElement cursor = object.get("cursor");
        boolean more = cursor != null && cursor.isJsonPrimitive();
        return new Page<>(list(object.get("entries"), SSDiskDB::entry), more ? Optional.of(cursor.getAsString()) : Optional.empty());
    }

    private final class KeyIterator implements Iterator<String> {
        private ScanOptions options;
        private Iterator<String> page = Collections.emptyIterator();
        private boolean done;

        KeyIterator(ScanOptions options) {
            this.options = options;
        }

        @Override
        public boolean hasNext() {
            while (!page.hasNext() && !done) {
                Page<String> next = scanKeys(options);
                page = next.entries().iterator();
                done = next.cursor().isEmpty();
                next.cursor().ifPresent(cursor -> options = options.cursor(cursor));
            }
            return page.hasNext();
        }

        @Override
        public String next() {
            if (!hasNext()) {
                throw new NoSuchElementException();
            }
            return page.next();
        }
    }

    // ---- Strings and keys ----

    /**
     * Reads a string key.
     *
     * @param key the key
     * @return the value, or empty; a stored null is {@link Value#NULL}
     */
    public Optional<Value> get(String key) {
        return optional(read("get", key));
    }

    /**
     * Reads a string key into a class of yours; see {@link Value#to}.
     *
     * @param key the key
     * @param type the class
     * @param <T> the class
     * @return the object, or empty for a missing key or a stored null
     */
    public <T> Optional<T> get(String key, Class<T> type) {
        return get(key).map(value -> value.to(type));
    }

    /**
     * Stores a value without expiry.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     */
    public void set(String key, Object value) {
        set(key, value, SetOptions.create());
    }

    /**
     * Stores a value with options.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @param options the options
     * @return false if one of them stopped the write
     */
    public boolean set(String key, Object value, SetOptions options) {
        return bool(write("set", key, value, options.json()));
    }

    /**
     * Stores a value with options and returns the previous one.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @param options the options
     * @return the previous value, or empty
     */
    public Optional<Value> setGet(String key, Object value, SetOptions options) {
        return optional(write("set", key, value, options.flag("get").json()));
    }

    /**
     * Stores a value only if the string key does not exist.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @return whether it was stored
     */
    public boolean setnx(String key, Object value) {
        return setnx(key, value, null);
    }

    /**
     * Stores a value only if the string key does not exist, with an expiry.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @param ttl the time until it expires, or null for never
     * @return whether it was stored
     */
    public boolean setnx(String key, Object value, Duration ttl) {
        return bool(write("setnx", key, value, expiry(ttl)));
    }

    /**
     * Stores a value and returns the previous one.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @return the previous value, or empty
     */
    public Optional<Value> getset(String key, Object value) {
        return getset(key, value, null);
    }

    /**
     * Stores a value and returns the previous one, with an expiry.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @param ttl the time until it expires, or null for never
     * @return the previous value, or empty
     */
    public Optional<Value> getset(String key, Object value, Duration ttl) {
        return optional(write("getset", key, value, expiry(ttl)));
    }

    /**
     * Appends to a string value.
     *
     * @param key the key
     * @param text the text
     * @return the new length in UTF-8 bytes
     */
    public long append(String key, String text) {
        return write("append", key, text).getAsLong();
    }

    /**
     * Measures a string value.
     *
     * @param key the key
     * @return the length in UTF-8 bytes, 0 if it is missing
     */
    public long strlen(String key) {
        return read("strlen", key).getAsLong();
    }

    /**
     * Deletes a key of any type.
     *
     * @param key the key
     * @return whether it existed
     */
    public boolean del(String key) {
        return bool(write("del", key));
    }

    /**
     * Deletes only this type of a key.
     *
     * @param key the key
     * @param type one of the types {@code string}, {@code hash}, {@code zset}, {@code list}, {@code set}, {@code pf}, {@code geo}, {@code stream} and {@code json}
     * @return whether it existed
     */
    public boolean del(String key, String type) {
        return bool(write("del", key, Map.of("type", type)));
    }

    /**
     * The same as {@link #del(String)}.
     *
     * @param key the key
     * @return whether it existed
     */
    public boolean unlink(String key) {
        return bool(write("unlink", key));
    }

    /**
     * Looks for a key of any type.
     *
     * @param key the key
     * @return whether it exists
     */
    public boolean exists(String key) {
        return bool(read("exists", key));
    }

    /**
     * Expires a key of any type after a time.
     *
     * @param key the key
     * @param ttl the time until it expires
     * @return false if it does not exist
     */
    public boolean expire(String key, Duration ttl) {
        return bool(write("expire", key, milliseconds(ttl)));
    }

    /**
     * The same as {@link #expire}.
     *
     * @param key the key
     * @param ttl the time until it expires
     * @return false if it does not exist
     */
    public boolean pexpire(String key, Duration ttl) {
        return bool(write("pexpire", key, milliseconds(ttl)));
    }

    /**
     * Expires a key at a time.
     *
     * @param key the key
     * @param at the time
     * @return false if it does not exist
     */
    public boolean expireat(String key, Instant at) {
        return bool(write("expireat", key, at.toEpochMilli()));
    }

    /**
     * Tells how long a key has left.
     *
     * @param key the key
     * @return the time, {@link #NO_EXPIRY}, or empty if the key does not exist
     */
    public Optional<Duration> ttl(String key) {
        return remaining(read("ttl", key));
    }

    /**
     * The same as {@link #ttl}.
     *
     * @param key the key
     * @return the time, {@link #NO_EXPIRY}, or empty if the key does not exist
     */
    public Optional<Duration> pttl(String key) {
        return remaining(read("pttl", key));
    }

    /**
     * Removes a key's expiry.
     *
     * @param key the key
     * @return whether it had one
     */
    public boolean persist(String key) {
        return bool(write("persist", key));
    }

    /**
     * Tells a key's type.
     *
     * @param key the key
     * @return the type (see {@link #del(String, String)}), or {@code none}
     */
    public String type(String key) {
        return read("type", key).getAsString();
    }

    /**
     * Renames a key, replacing {@code newKey}. A missing key is an {@link SSDiskDBException.Operation}.
     *
     * @param key the key
     * @param newKey the new key
     */
    public void rename(String key, String newKey) {
        write("rename", key, newKey);
    }

    /**
     * Renames a key unless {@code newKey} exists.
     *
     * @param key the key
     * @param newKey the new key
     * @return whether it was renamed
     */
    public boolean renamenx(String key, String newKey) {
        return bool(write("renamenx", key, newKey));
    }

    /**
     * Lists the keys matching a glob pattern with {@code *} and {@code ?}. For many prefer {@link #scanIter}.
     *
     * @param pattern the pattern
     * @return the keys
     */
    public List<String> keys(String pattern) {
        return strings(read("keys", pattern));
    }

    /**
     * Reads one page of keys; {@link #scanIter} reads them all.
     *
     * @param options the options
     * @return the page
     */
    public Page<String> scanKeys(ScanOptions options) {
        JsonObject page = read("scanKeys", options.keysJson()).getAsJsonObject();
        String cursor = page.get("cursor").getAsString();
        return new Page<>(strings(page.get("keys")), cursor.equals("0") ? Optional.empty() : Optional.of(cursor));
    }

    /**
     * Iterates over keys, fetching a page at a time. Keys created or deleted meanwhile may or may not
     * appear, and a key that exists as two types appears twice.
     *
     * @param options the options
     * @return the keys
     */
    public Iterable<String> scanIter(ScanOptions options) {
        return () -> new KeyIterator(options);
    }

    /**
     * Reads one page of string keys and their values, in key order.
     *
     * @param options the options
     * @return the page
     */
    public Page<Entry> scan(ScanOptions options) {
        return page(read("scan", options.json()));
    }

    /**
     * Picks a random key.
     *
     * @return the key, or empty if there are none
     */
    public Optional<String> randomkey() {
        return optional(read("randomkey")).map(Value::asString);
    }

    /**
     * Counts the keys of this namespace.
     *
     * @return the number
     */
    public long dbsize() {
        return read("dbsize").getAsLong();
    }

    /**
     * Reads several string keys.
     *
     * @param keys the keys
     * @return the values in order, empty for the missing ones
     */
    public List<Optional<Value>> mget(String... keys) {
        return list(read("mget", List.of(keys)), SSDiskDB::optional);
    }

    /**
     * Stores several string keys in one atomic write.
     *
     * @param values the keys and values
     * @return how many
     */
    public long mset(Map<String, ?> values) {
        return mset(values, null);
    }

    /**
     * Stores several string keys in one atomic write, with an expiry.
     *
     * @param values the keys and values
     * @param ttl the time until it expires, or null for never
     * @return how many
     */
    public long mset(Map<String, ?> values, Duration ttl) {
        return write("mset", entries(values, ttl)).getAsLong();
    }

    /**
     * Stores several string keys only if none of them exists.
     *
     * @param values the keys and values
     * @return whether they were stored
     */
    public boolean msetnx(Map<String, ?> values) {
        return msetnx(values, null);
    }

    /**
     * Stores several string keys only if none of them exists, with an expiry.
     *
     * @param values the keys and values
     * @param ttl the time until it expires, or null for never
     * @return whether they were stored
     */
    public boolean msetnx(Map<String, ?> values, Duration ttl) {
        return bool(write("msetnx", entries(values, ttl)));
    }

    /**
     * Deletes several <em>string</em> keys in one write.
     *
     * @param keys the keys
     * @return the number of distinct keys given, existing or not
     */
    public long mdelete(String... keys) {
        return write("mdelete", List.of(keys)).getAsLong();
    }

    /**
     * Applies {@code set} and {@code delete} operations in one atomic write.
     *
     * @param operations the operations
     * @return how many
     */
    public long batch(Operation... operations) {
        return write("batch", array(List.of(operations), Operation::json)).getAsLong();
    }

    /**
     * Reads every stored record of this namespace in one answer. Prefer {@link #getAllKeysPage}.
     *
     * @return the records
     */
    public List<Entry> getAllKeys() {
        return list(read("getAllKeys"), SSDiskDB::entry);
    }

    /**
     * Reads one page of stored records of every type. A hash is one record per field.
     *
     * @param options the options
     * @return the page
     */
    public Page<Entry> getAllKeysPage(ScanOptions options) {
        return page(read("getAllKeysPage", options.json()));
    }

    // ---- Counters ----

    /**
     * Adds 1 to an integer counter; a missing one counts as 0.
     *
     * @param key the key
     * @return the new value
     */
    public long incr(String key) {
        return write("incr", key).getAsLong();
    }

    /**
     * Subtracts 1 from an integer counter.
     *
     * @param key the key
     * @return the new value
     */
    public long decr(String key) {
        return write("decr", key).getAsLong();
    }

    /**
     * Adds to an integer counter.
     *
     * @param key the key
     * @param amount the amount
     * @return the new value
     */
    public long incrby(String key, long amount) {
        return write("incrby", key, amount).getAsLong();
    }

    /**
     * Subtracts from an integer counter.
     *
     * @param key the key
     * @param amount the amount
     * @return the new value
     */
    public long decrby(String key, long amount) {
        return write("decrby", key, amount).getAsLong();
    }

    // ---- Hashes ----

    /**
     * Stores one hash field. Each field has its own expiry.
     *
     * @param name the name of the collection
     * @param field the field
     * @param value the value; see {@link Value#of}
     */
    public void hset(String name, String field, Object value) {
        hset(name, field, value, null);
    }

    /**
     * Stores one hash field, with an expiry.
     *
     * @param name the name of the collection
     * @param field the field
     * @param value the value; see {@link Value#of}
     * @param ttl the time until it expires, or null for never
     */
    public void hset(String name, String field, Object value, Duration ttl) {
        write("hset", name, field, value, expiry(ttl));
    }

    /**
     * Reads one hash field.
     *
     * @param name the name of the collection
     * @param field the field
     * @return the value, or empty
     */
    public Optional<Value> hget(String name, String field) {
        return optional(read("hget", name, field));
    }

    /**
     * Deletes one hash field.
     *
     * @param name the name of the collection
     * @param field the field
     * @return whether it existed
     */
    public boolean hdel(String name, String field) {
        return bool(write("hdel", name, field));
    }

    /**
     * Reads a whole hash.
     *
     * @param name the name of the collection
     * @return the fields, none if it does not exist
     */
    public Map<String, Value> hgetall(String name) {
        return Value.fromWire(read("hgetall", name)).asMap();
    }

    /**
     * Reads several hash fields.
     *
     * @param name the name of the collection
     * @param fields the fields
     * @return the values in order, empty for the missing ones
     */
    public List<Optional<Value>> hmget(String name, String... fields) {
        return list(read("hmget", name, List.of(fields)), SSDiskDB::optional);
    }

    /**
     * Stores several hash fields in one atomic write.
     *
     * @param name the name of the collection
     * @param fields the fields
     * @return how many
     */
    public long hmset(String name, Map<String, ?> fields) {
        return hmset(name, fields, null);
    }

    /**
     * Stores several hash fields in one atomic write, with an expiry.
     *
     * @param name the name of the collection
     * @param fields the fields
     * @param ttl the time until it expires, or null for never
     * @return how many
     */
    public long hmset(String name, Map<String, ?> fields, Duration ttl) {
        return write("hmset", name, fields, expiry(ttl)).getAsLong();
    }

    /**
     * Looks for a hash field.
     *
     * @param name the name of the collection
     * @param field the field
     * @return whether it exists
     */
    public boolean hexists(String name, String field) {
        return bool(read("hexists", name, field));
    }

    /**
     * Counts the fields of a hash.
     *
     * @param name the name of the collection
     * @return the number
     */
    public long hlen(String name) {
        return read("hlen", name).getAsLong();
    }

    /**
     * Lists the field names of a hash.
     *
     * @param name the name of the collection
     * @return the names
     */
    public List<String> hkeys(String name) {
        return strings(read("hkeys", name));
    }

    /**
     * Lists the field values of a hash.
     *
     * @param name the name of the collection
     * @return the values
     */
    public List<Value> hvals(String name) {
        return list(read("hvals", name), Value::fromWire);
    }

    /**
     * Adds to an integer hash field.
     *
     * @param name the name of the collection
     * @param field the field
     * @param amount the amount
     * @return the new value
     */
    public long hincrby(String name, String field, long amount) {
        return write("hincrby", name, field, amount).getAsLong();
    }

    // ---- Sorted sets ----

    /**
     * Adds a member or changes its score. Each member has its own expiry.
     *
     * @param name the name of the collection
     * @param member the member
     * @param score the score
     */
    public void zset(String name, String member, double score) {
        zset(name, member, score, null);
    }

    /**
     * Adds a member or changes its score, with an expiry.
     *
     * @param name the name of the collection
     * @param member the member
     * @param score the score
     * @param ttl the time until it expires, or null for never
     */
    public void zset(String name, String member, double score, Duration ttl) {
        write("zset", name, member, score, expiry(ttl));
    }

    /**
     * Reads a member's score.
     *
     * @param name the name of the collection
     * @param member the member
     * @return the score, or empty
     */
    public OptionalDouble zget(String name, String member) {
        JsonElement score = read("zget", name, member);
        return Value.isUndefined(score) ? OptionalDouble.empty() : OptionalDouble.of(score.getAsDouble());
    }

    /**
     * The same as {@link #zget}.
     *
     * @param name the name of the collection
     * @param member the member
     * @return the score, or empty
     */
    public OptionalDouble zscore(String name, String member) {
        JsonElement score = read("zscore", name, member);
        return Value.isUndefined(score) ? OptionalDouble.empty() : OptionalDouble.of(score.getAsDouble());
    }

    /**
     * Removes a member.
     *
     * @param name the name of the collection
     * @param member the member
     * @return whether it existed
     */
    public boolean zdel(String name, String member) {
        return bool(write("zdel", name, member));
    }

    /**
     * The same as {@link #zdel}.
     *
     * @param name the name of the collection
     * @param member the member
     * @return whether it existed
     */
    public boolean zrem(String name, String member) {
        return bool(write("zrem", name, member));
    }

    /**
     * Lists members by rank, lowest score first.
     *
     * @param name the name of the collection
     * @param start the first position; negative counts from the end
     * @param stop the last position, inclusive
     * @return the members
     */
    public List<String> zrange(String name, long start, long stop) {
        return strings(read("zrange", name, start, stop));
    }

    /**
     * Lists members with their scores by rank, lowest score first.
     *
     * @param name the name of the collection
     * @param start the first position; negative counts from the end
     * @param stop the last position, inclusive
     * @return the members
     */
    public List<ScoredMember> zrangeWithScores(String name, long start, long stop) {
        return list(read("zrange", name, start, stop, Map.of("withScores", true)), SSDiskDB::scored);
    }

    /**
     * Lists members by rank, highest score first.
     *
     * @param name the name of the collection
     * @param start the first position; negative counts from the end
     * @param stop the last position, inclusive
     * @return the members
     */
    public List<String> zrevrange(String name, long start, long stop) {
        return strings(read("zrevrange", name, start, stop));
    }

    /**
     * Lists members with their scores by rank, highest score first.
     *
     * @param name the name of the collection
     * @param start the first position; negative counts from the end
     * @param stop the last position, inclusive
     * @return the members
     */
    public List<ScoredMember> zrevrangeWithScores(String name, long start, long stop) {
        return list(read("zrevrange", name, start, stop, Map.of("withScores", true)), SSDiskDB::scored);
    }

    /**
     * Lists members by score, lowest first.
     *
     * @param name the name of the collection
     * @param range the scores
     * @return the members
     */
    public List<String> zrangebyscore(String name, ScoreRange range) {
        return strings(read("zrangebyscore", name, range.min(), range.max(), range.json(false)));
    }

    /**
     * Lists members with their scores by score, lowest first.
     *
     * @param name the name of the collection
     * @param range the scores
     * @return the members
     */
    public List<ScoredMember> zrangebyscoreWithScores(String name, ScoreRange range) {
        return list(read("zrangebyscore", name, range.min(), range.max(), range.json(true)), SSDiskDB::scored);
    }

    /**
     * Lists members by score, highest first.
     *
     * @param name the name of the collection
     * @param range the scores
     * @return the members
     */
    public List<String> zrevrangebyscore(String name, ScoreRange range) {
        return strings(read("zrevrangebyscore", name, range.max(), range.min(), range.json(false)));
    }

    /**
     * Lists members with their scores by score, highest first.
     *
     * @param name the name of the collection
     * @param range the scores
     * @return the members
     */
    public List<ScoredMember> zrevrangebyscoreWithScores(String name, ScoreRange range) {
        return list(read("zrevrangebyscore", name, range.max(), range.min(), range.json(true)), SSDiskDB::scored);
    }

    /**
     * Tells a member's rank by ascending score.
     *
     * @param name the name of the collection
     * @param member the member
     * @return the rank, starting at 0, or empty
     */
    public OptionalLong zrank(String name, String member) {
        JsonElement rank = read("zrank", name, member);
        return Value.isUndefined(rank) ? OptionalLong.empty() : OptionalLong.of(rank.getAsLong());
    }

    /**
     * Tells a member's rank by descending score.
     *
     * @param name the name of the collection
     * @param member the member
     * @return the rank, starting at 0, or empty
     */
    public OptionalLong zrevrank(String name, String member) {
        JsonElement rank = read("zrevrank", name, member);
        return Value.isUndefined(rank) ? OptionalLong.empty() : OptionalLong.of(rank.getAsLong());
    }

    /**
     * Counts the members.
     *
     * @param name the name of the collection
     * @return the number
     */
    public long zcard(String name) {
        return read("zcard", name).getAsLong();
    }

    /**
     * Counts the members in a score range.
     *
     * @param name the name of the collection
     * @param range the scores
     * @return the number
     */
    public long zcount(String name, ScoreRange range) {
        return read("zcount", name, range.min(), range.max()).getAsLong();
    }

    /**
     * Adds to a member's score; a missing member starts at 0.
     *
     * @param name the name of the collection
     * @param member the member
     * @param amount the amount
     * @return the new score
     */
    public double zincrby(String name, String member, double amount) {
        return write("zincrby", name, member, amount).getAsDouble();
    }

    /**
     * Removes the members in a score range.
     *
     * @param name the name of the collection
     * @param range the scores
     * @return how many
     */
    public long zremrangebyscore(String name, ScoreRange range) {
        return write("zremrangebyscore", name, range.min(), range.max()).getAsLong();
    }

    // ---- Conditional writes and rate limits ----

    /**
     * Applies all operations, or none of them if a check fails.
     *
     * @param checks the checks, possibly none
     * @param operations the operations
     * @return the outcome
     */
    public AtomicResult atomic(List<Check> checks, Operation... operations) {
        JsonObject request = new JsonObject();
        request.add("checks", array(checks, Check::json));
        request.add("operations", array(List.of(operations), Operation::json));
        JsonObject answer = write("atomic", request).getAsJsonObject();
        JsonElement failed = answer.get("failedCheck");
        return new AtomicResult(
                bool(answer.get("ok")),
                failed == null || !failed.isJsonPrimitive() ? OptionalInt.empty() : OptionalInt.of(failed.getAsInt()),
                answer.has("results") ? list(answer.get("results"), Value::fromWire) : List.of());
    }

    /**
     * Stores a value only if the key currently has the expected one.
     *
     * @param key the key
     * @param expected the current value, or null if the key must not exist ({@link Value#NULL} is a stored null)
     * @param value the value; see {@link Value#of}
     * @return whether it was stored
     */
    public boolean cas(String key, Object expected, Object value) {
        return cas(key, expected, value, null);
    }

    /**
     * Stores a value only if the key currently has the expected one, with an expiry.
     *
     * @param key the key
     * @param expected the current value, or null if the key must not exist ({@link Value#NULL} is a stored null)
     * @param value the value; see {@link Value#of}
     * @param ttl the time until it expires, or null for never
     * @return whether it was stored
     */
    public boolean cas(String key, Object expected, Object value, Duration ttl) {
        return bool(write("cas", key, expected == null ? Value.undefined() : expected, value, expiry(ttl)));
    }

    /**
     * Counts a request against a token-bucket limit. A refused one changes nothing.
     *
     * @param key the key
     * @param limit the limit
     * @return the answer
     */
    public RateLimitResult rateLimit(String key, RateLimit limit) {
        JsonObject answer = write("rateLimit", key, limit.json()).getAsJsonObject();
        long retry = answer.get("retryAfter").getAsLong();
        return new RateLimitResult(
                bool(answer.get("allowed")),
                answer.get("limit").getAsLong(),
                answer.get("remaining").getAsLong(),
                retry < 0 ? Optional.empty() : Optional.of(Duration.ofMillis(retry)),
                Duration.ofMillis(answer.get("resetAfter").getAsLong()));
    }

    // ---- Lists ----

    /**
     * Puts values at the head, one after the other; the last one ends up first.
     *
     * @param name the name of the collection
     * @param items the values; see {@link Value#of}
     * @return the length
     */
    public long lpush(String name, Object... items) {
        return write("lpush", name, items).getAsLong();
    }

    /**
     * Puts values at the tail.
     *
     * @param name the name of the collection
     * @param items the values; see {@link Value#of}
     * @return the length
     */
    public long rpush(String name, Object... items) {
        return write("rpush", name, items).getAsLong();
    }

    /**
     * Removes and returns the first value.
     *
     * @param name the name of the collection
     * @return the value, or empty
     */
    public Optional<Value> lpop(String name) {
        return optional(write("lpop", name));
    }

    /**
     * Removes and returns the last value.
     *
     * @param name the name of the collection
     * @return the value, or empty
     */
    public Optional<Value> rpop(String name) {
        return optional(write("rpop", name));
    }

    /**
     * Lists values by position.
     *
     * @param name the name of the collection
     * @param start the first position; negative counts from the end
     * @param stop the last position, inclusive
     * @return the values
     */
    public List<Value> lrange(String name, long start, long stop) {
        return list(read("lrange", name, start, stop), Value::fromWire);
    }

    /**
     * Counts the values of a list.
     *
     * @param name the name of the collection
     * @return the length
     */
    public long llen(String name) {
        return read("llen", name).getAsLong();
    }

    /**
     * Reads the value at a position.
     *
     * @param name the name of the collection
     * @param index the position; negative counts from the end
     * @return the value, or empty
     */
    public Optional<Value> lindex(String name, long index) {
        return optional(read("lindex", name, index));
    }

    // ---- Sets ----

    /**
     * Adds members.
     *
     * @param name the name of the collection
     * @param members the members; see {@link Value#of}
     * @return how many were new
     */
    public long sadd(String name, Object... members) {
        return write("sadd", name, members).getAsLong();
    }

    /**
     * Removes members.
     *
     * @param name the name of the collection
     * @param members the members; see {@link Value#of}
     * @return how many existed
     */
    public long srem(String name, Object... members) {
        return write("srem", name, members).getAsLong();
    }

    /**
     * Lists the members.
     *
     * @param name the name of the collection
     * @return the members
     */
    public List<Value> smembers(String name) {
        return list(read("smembers", name), Value::fromWire);
    }

    /**
     * Looks for a member.
     *
     * @param name the name of the collection
     * @param member the member; see {@link Value#of}
     * @return whether it is one
     */
    public boolean sismember(String name, Object member) {
        return bool(read("sismember", name, member));
    }

    /**
     * Counts the members.
     *
     * @param name the name of the collection
     * @return the number
     */
    public long scard(String name) {
        return read("scard", name).getAsLong();
    }

    // ---- Bits, and sets that count exactly (the server's pf operations) ----

    /**
     * Sets one bit of a string key.
     *
     * @param key the key
     * @param offset the bit
     * @param bit the new bit
     * @return the previous bit
     */
    public boolean setbit(String key, long offset, boolean bit) {
        return bool(write("setbit", key, offset, bit ? 1 : 0));
    }

    /**
     * Reads one bit of a string key.
     *
     * @param key the key
     * @param offset the bit
     * @return the bit
     */
    public boolean getbit(String key, long offset) {
        return bool(read("getbit", key, offset));
    }

    /**
     * Counts the bits that are 1.
     *
     * @param key the key
     * @return the number
     */
    public long bitcount(String key) {
        return read("bitcount", key).getAsLong();
    }

    /**
     * Combines string keys bit by bit.
     *
     * @param operation {@code AND}, {@code OR} or {@code XOR}
     * @param destination the key to write
     * @param sources the keys to read
     * @return the length of the result in bytes
     */
    public long bitop(String operation, String destination, String... sources) {
        return write("bitop", operation, destination, List.of(sources)).getAsLong();
    }

    /**
     * Runs operations on single bits.
     *
     * @param key the key
     * @param operations the operations
     * @return one result per operation
     */
    public List<Long> bitfield(String key, BitOperation... operations) {
        return list(write("bitfield", key, List.of(operations)), JsonElement::getAsLong);
    }

    /**
     * Adds values.
     *
     * @param key the key
     * @param items the values; see {@link Value#of}
     * @return whether any was new
     */
    public boolean pfadd(String key, Object... items) {
        return bool(write("pfadd", key, items));
    }

    /**
     * Counts the distinct values in the keys together.
     *
     * @param keys the keys
     * @return the number
     */
    public long pfcount(String... keys) {
        return read("pfcount", List.of(keys)).getAsLong();
    }

    /**
     * Adds the values of the sources to the destination.
     *
     * @param destination the key to write
     * @param sources the keys to read
     * @return its number of values
     */
    public long pfmerge(String destination, String... sources) {
        return write("pfmerge", destination, List.of(sources)).getAsLong();
    }

    // ---- Geospatial ----

    /**
     * Adds places.
     *
     * @param key the key
     * @param places the places
     * @return how many were new
     */
    public long geoadd(String key, GeoMember... places) {
        return write("geoadd", key, List.of(places)).getAsLong();
    }

    /**
     * Measures the distance between two members.
     *
     * @param key the key
     * @param first a member
     * @param second another member
     * @param unit the unit
     * @return the distance, or empty if one is missing
     */
    public OptionalDouble geodist(String key, String first, String second, GeoUnit unit) {
        JsonElement distance = read("geodist", key, first, second, unit.wire);
        return Value.isUndefined(distance) ? OptionalDouble.empty() : OptionalDouble.of(distance.getAsDouble());
    }

    /**
     * Lists the members within a radius, not sorted by distance.
     *
     * @param key the key
     * @param longitude degrees east
     * @param latitude degrees north
     * @param radius the radius
     * @param unit the unit
     * @return the members
     */
    public List<String> geosearch(String key, double longitude, double latitude, double radius, GeoUnit unit) {
        return strings(read("geosearch", key, longitude, latitude, radius, unit.wire));
    }

    // ---- Streams ----

    /**
     * Appends an entry with an ID made by the server.
     *
     * @param key the key
     * @param fields the fields
     * @return the ID
     */
    public String xadd(String key, Map<String, ?> fields) {
        return xadd(key, "*", fields);
    }

    /**
     * Appends an entry with an ID of yours.
     *
     * @param key the key
     * @param id the ID, above the last one
     * @param fields the fields
     * @return the ID
     */
    public String xadd(String key, String id, Map<String, ?> fields) {
        return write("xadd", key, fields, id).getAsString();
    }

    /**
     * Lists the entries between two IDs.
     *
     * @param key the key
     * @param start the first ID, or {@code -}; exclusive with {@code (} in front
     * @param end the last ID, or {@code +}
     * @return the entries
     */
    public List<StreamEntry> xrange(String key, String start, String end) {
        return list(read("xrange", key, start, end), SSDiskDB::streamEntry);
    }

    /**
     * Lists the first entries between two IDs.
     *
     * @param key the key
     * @param start the first ID, or {@code -}; exclusive with {@code (} in front
     * @param end the last ID, or {@code +}
     * @param count how many to return at most
     * @return the entries
     */
    public List<StreamEntry> xrange(String key, String start, String end, int count) {
        return list(read("xrange", key, start, end, count), SSDiskDB::streamEntry);
    }

    /**
     * Reads the entries after an ID of each stream. Never waits.
     *
     * @param streams for each stream, the ID after which to read
     * @param count how many to return at most from each
     * @return the entries by stream; streams without new ones are left out
     */
    public Map<String, List<StreamEntry>> xread(Map<String, String> streams, int count) {
        Map<String, List<StreamEntry>> answer = new LinkedHashMap<>();
        for (JsonElement stream : read("xread", streams, count).getAsJsonArray()) {
            JsonObject object = stream.getAsJsonObject();
            answer.put(object.get("key").getAsString(), list(object.get("entries"), SSDiskDB::streamEntry));
        }
        return answer;
    }

    // ---- JSON documents ----

    /**
     * Stores a document, or a part of one.
     *
     * @param key the key
     * @param path a dotted path such as {@code $.user.name}; {@code $} is the whole document
     * @param value the value; see {@link Value#of}
     */
    public void jsonset(String key, String path, Object value) {
        write("jsonset", key, value, path);
    }

    /**
     * Reads a document, or a part of one.
     *
     * @param key the key
     * @param path a dotted path such as {@code $.user.name}; {@code $} is the whole document
     * @return the value, or empty
     */
    public Optional<Value> jsonget(String key, String path) {
        return optional(read("jsonget", key, path));
    }

    /**
     * Deletes a document, or a part of one.
     *
     * @param key the key
     * @param path a dotted path such as {@code $.user.name}; {@code $} is the whole document
     * @return whether it existed
     */
    public boolean jsondel(String key, String path) {
        return bool(write("jsondel", key, path));
    }

    // ---- Everything else ----

    /**
     * Reads counters and latencies of the whole server, not only of this namespace.
     *
     * @return the numbers
     */
    public Map<String, Value> stats() {
        return Value.fromWire(read("stats")).asMap();
    }

    /**
     * Deletes every key of this namespace. Other namespaces are not touched.
     */
    public void flush() {
        write("flush");
    }

    /**
     * The same as {@link #flush}.
     */
    public void flushall() {
        write("flushall");
    }

    /**
     * Calls a server operation by its own name, for operations newer than this client. Always treated as
     * a write.
     *
     * @param action the operation
     * @param args its arguments; see {@link Value#of}
     * @return the answer, or empty
     */
    public Optional<Value> execute(String action, Object... args) {
        return optional(write(action, args));
    }
}
