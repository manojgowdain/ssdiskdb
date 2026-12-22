package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonObject;
import java.time.Duration;

/** Options of {@link SSDiskDB#set(String, Object, SetOptions)}. Each method returns a changed copy. */
public final class SetOptions {
    private final JsonObject json;

    private SetOptions(JsonObject json) {
        this.json = json;
    }

    /**
     * Writes always, without expiry.
     *
     * @return the options
     */
    public static SetOptions create() {
        return new SetOptions(new JsonObject());
    }

    /**
     * Expires the key after this time. Without it the key never expires, even if it had an expiry
     * before.
     *
     * @param ttl the time
     * @return the options
     */
    public SetOptions ttl(Duration ttl) {
        JsonObject copy = json.deepCopy();
        copy.addProperty("ttl", SSDiskDB.milliseconds(ttl));
        return new SetOptions(copy);
    }

    /**
     * Writes only if the key does not exist.
     *
     * @return the options
     */
    public SetOptions ifNotExists() {
        return flag("nx");
    }

    /**
     * Writes only if the key exists.
     *
     * @return the options
     */
    public SetOptions ifExists() {
        return flag("xx");
    }

    /**
     * Keeps the key's current expiry.
     *
     * @return the options
     */
    public SetOptions keepTtl() {
        return flag("keepTtl");
    }

    SetOptions flag(String name) {
        JsonObject copy = json.deepCopy();
        copy.addProperty(name, true);
        return new SetOptions(copy);
    }

    JsonObject json() {
        return json;
    }
}
