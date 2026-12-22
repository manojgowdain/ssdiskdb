package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;

/** A connection to the server; the operations above it are the same for every transport. */
interface Wire extends AutoCloseable {
    /**
     * Runs an operation of the catalog. A failed read is repeated once; a write never, because the
     * server could have applied it already.
     */
    JsonElement call(boolean write, String action, JsonArray args);

    /** Returns the server's version, empty from a server before 1.0. */
    String handshake();

    void heartbeat();

    @Override
    void close();
}
