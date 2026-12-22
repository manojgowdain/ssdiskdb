package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonObject;
import java.time.Duration;

/** One write of {@link SSDiskDB#batch} or {@link SSDiskDB#atomic}. */
public final class Operation {
    private final JsonObject json;

    private Operation(JsonObject json) {
        this.json = json;
    }

    private static Operation of(String type, String key) {
        JsonObject json = new JsonObject();
        json.addProperty("type", type);
        json.addProperty("key", key);
        return new Operation(json);
    }

    private Operation with(String name, Object value) {
        JsonObject copy = json.deepCopy();
        copy.add(name, Value.of(value).toWire());
        return new Operation(copy);
    }

    /**
     * Stores a string key.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @return the operation
     */
    public static Operation set(String key, Object value) {
        return of("set", key).with("value", value);
    }

    /**
     * Deletes a string key.
     *
     * @param key the key
     * @return the operation
     */
    public static Operation delete(String key) {
        return of("delete", key);
    }

    /**
     * Adds to an integer counter. Only for {@code atomic}.
     *
     * @param key the key
     * @param by the amount
     * @return the operation
     */
    public static Operation incr(String key, long by) {
        return of("incr", key).with("by", by);
    }

    /**
     * Stores a hash field. Only for {@code atomic}.
     *
     * @param key the hash
     * @param field the field
     * @param value the value; see {@link Value#of}
     * @return the operation
     */
    public static Operation hset(String key, String field, Object value) {
        return of("hset", key).with("field", field).with("value", value);
    }

    /**
     * Deletes a hash field. Only for {@code atomic}.
     *
     * @param key the hash
     * @param field the field
     * @return the operation
     */
    public static Operation hdel(String key, String field) {
        return of("hdel", key).with("field", field);
    }

    /**
     * Adds to an integer hash field. Only for {@code atomic}.
     *
     * @param key the hash
     * @param field the field
     * @param by the amount
     * @return the operation
     */
    public static Operation hincrby(String key, String field, long by) {
        return of("hincrby", key).with("field", field).with("by", by);
    }

    /**
     * Expires what a {@code set} or {@code hset} writes after this time.
     *
     * @param ttl the time
     * @return a changed copy
     */
    public Operation ttl(Duration ttl) {
        return with("ttl", SSDiskDB.milliseconds(ttl));
    }

    /**
     * Keeps the current expiry of the key of a {@code set}. Only for {@code atomic}.
     *
     * @return a changed copy
     */
    public Operation keepTtl() {
        return with("keepTtl", true);
    }

    JsonObject json() {
        return json;
    }
}
