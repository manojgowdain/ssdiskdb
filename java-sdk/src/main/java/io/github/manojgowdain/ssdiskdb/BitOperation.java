package io.github.manojgowdain.ssdiskdb;

/**
 * One operation of {@link SSDiskDB#bitfield}, on a single bit and not, as in Redis, on an integer field.
 *
 * @param operation {@code GET}, {@code SET} or {@code INCRBY}
 * @param offset the bit
 * @param value the new bit or the amount; null for {@code GET}
 */
public record BitOperation(String operation, long offset, Long value) {
    /**
     * Reads a bit.
     *
     * @param offset the bit
     * @return the operation
     */
    public static BitOperation get(long offset) {
        return new BitOperation("GET", offset, null);
    }

    /**
     * Sets a bit, and returns the previous one.
     *
     * @param offset the bit
     * @param bit the new bit
     * @return the operation
     */
    public static BitOperation set(long offset, boolean bit) {
        return new BitOperation("SET", offset, bit ? 1L : 0L);
    }

    /**
     * Adds to a bit.
     *
     * @param offset the bit
     * @param amount the amount
     * @return the operation
     */
    public static BitOperation incrBy(long offset, long amount) {
        return new BitOperation("INCRBY", offset, amount);
    }
}
