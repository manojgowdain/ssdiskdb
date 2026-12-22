package io.github.manojgowdain.ssdiskdb;

import java.util.Map;

/**
 * One entry of a stream.
 *
 * @param id its ID, such as {@code 1700000000000-0}
 * @param fields its fields
 */
public record StreamEntry(String id, Map<String, Value> fields) {}
