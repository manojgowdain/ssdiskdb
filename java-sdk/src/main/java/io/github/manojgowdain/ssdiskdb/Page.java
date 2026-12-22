package io.github.manojgowdain.ssdiskdb;

import java.util.List;
import java.util.Optional;

/**
 * One page of a scan.
 *
 * @param entries the entries, possibly none before the last page
 * @param cursor for {@link ScanOptions#cursor} of the next call; empty after the last page
 * @param <T> the entries' type
 */
public record Page<T>(List<T> entries, Optional<String> cursor) {}
