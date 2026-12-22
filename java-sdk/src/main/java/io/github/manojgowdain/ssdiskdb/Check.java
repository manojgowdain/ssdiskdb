package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonObject;

/** A condition of {@link SSDiskDB#atomic}. */
public final class Check {
    private final JsonObject json;

    private Check(JsonObject json) {
        this.json = json;
    }

    private Check with(String name, Object value) {
        JsonObject copy = json.deepCopy();
        copy.add(name, Value.of(value).toWire());
        return new Check(copy);
    }

    /**
     * Holds if the string key has exactly this value.
     *
     * @param key the key
     * @param value the value; see {@link Value#of}
     * @return the check
     */
    public static Check equalTo(String key, Object value) {
        return new Check(new JsonObject()).with("key", key).with("equals", value);
    }

    /**
     * Holds if the string key exists.
     *
     * @param key the key
     * @return the check
     */
    public static Check exists(String key) {
        return new Check(new JsonObject()).with("key", key).with("exists", true);
    }

    /**
     * Holds if the string key does not exist.
     *
     * @param key the key
     * @return the check
     */
    public static Check missing(String key) {
        return new Check(new JsonObject()).with("key", key).with("exists", false);
    }

    /**
     * Checks this field of the hash {@code key} instead of a string key.
     *
     * @param field the field
     * @return a changed copy
     */
    public Check field(String field) {
        return with("field", field);
    }

    JsonObject json() {
        return json;
    }
}
