package io.github.manojgowdain.ssdiskdb;

import java.time.Instant;
import java.util.Optional;

/**
 * A stored record.
 *
 * @param key the key; from {@code getAllKeys} and {@code getAllKeysPage} the storage key, which starts
 *     with the type: {@code s:name}, {@code h:hash:field} and so on
 * @param value the value
 * @param expiresAt when it expires; only {@code getAllKeys} and {@code getAllKeysPage} tell
 */
public record Entry(String key, Value value, Optional<Instant> expiresAt) {}
