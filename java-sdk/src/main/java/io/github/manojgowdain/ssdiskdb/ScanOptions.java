package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonObject;

/**
 * Selects keys or records for {@link SSDiskDB#scanKeys}, {@link SSDiskDB#scanIter}, {@link
 * SSDiskDB#scan} and {@link SSDiskDB#getAllKeysPage}. Each method returns a changed copy.
 */
public final class ScanOptions {
    private final JsonObject json;

    private ScanOptions(JsonObject json) {
        this.json = json;
    }

    /**
     * Everything, from the start.
     *
     * @return the options
     */
    public static ScanOptions create() {
        return new ScanOptions(new JsonObject());
    }

    private ScanOptions with(String name, Object value) {
        JsonObject copy = json.deepCopy();
        copy.add(name, Value.of(value).toWire());
        return new ScanOptions(copy);
    }

    /**
     * Continues after a page.
     *
     * @param cursor the cursor of that page
     * @return the options
     */
    public ScanOptions cursor(String cursor) {
        return with("cursor", cursor);
    }

    /**
     * Only keys matching a glob pattern with {@code *} and {@code ?}. For {@code scanKeys} and
     * {@code scanIter}.
     *
     * @param pattern the pattern
     * @return the options
     */
    public ScanOptions match(String pattern) {
        return with("match", pattern);
    }

    /**
     * Only keys that start with this. For {@code scan}.
     *
     * @param prefix the prefix
     * @return the options
     */
    public ScanOptions prefix(String prefix) {
        return with("prefix", prefix);
    }

    /**
     * Only records whose storage key contains this text, ignoring case. For {@code getAllKeysPage}.
     *
     * @param text the text
     * @return the options
     */
    public ScanOptions search(String text) {
        return with("search", text);
    }

    /**
     * Only one type. For {@code scanKeys} and {@code scanIter}: {@code string}, {@code hash}, {@code
     * zset}, {@code list}, {@code set}, {@code pf}, {@code geo}, {@code stream} or {@code json}. For
     * {@code getAllKeysPage} the same, but {@code exact-set} for {@code pf} and {@code geospatial} for
     * {@code geo}.
     *
     * @param name the type
     * @return the options
     */
    public ScanOptions type(String name) {
        return with("type", name);
    }

    /**
     * The page size (100 unless set; at most 5000 for {@code scan}, 500 for {@code getAllKeysPage}).
     *
     * @param size the number of entries
     * @return the options
     */
    public ScanOptions limit(int size) {
        return with("limit", size);
    }

    /** For scanKeys, which calls the page size "count" and wants one. */
    JsonObject keysJson() {
        JsonObject copy = json.deepCopy();
        copy.add("count", copy.has("limit") ? copy.remove("limit") : Value.of(100).toWire());
        return copy;
    }

    JsonObject json() {
        return json;
    }
}
