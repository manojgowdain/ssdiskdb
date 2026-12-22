package io.github.manojgowdain.ssdiskdb;

import java.util.List;
import java.util.OptionalInt;

/**
 * The outcome of {@link SSDiskDB#atomic}.
 *
 * @param ok false if a check failed; nothing was written then
 * @param failedCheck the index of the first failed check
 * @param results one entry per operation if {@code ok}
 */
public record AtomicResult(boolean ok, OptionalInt failedCheck, List<Value> results) {}
