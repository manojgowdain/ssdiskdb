package io.github.manojgowdain.ssdiskdb;

import java.time.Duration;
import java.util.Optional;

/**
 * The answer of {@link SSDiskDB#rateLimit}.
 *
 * @param allowed whether the request may go ahead
 * @param limit the configured limit
 * @param remaining how many requests would be allowed right now, after this one
 * @param retryAfter how long until this request would be allowed: zero when it was, and empty when its
 *     cost is above the burst, so it never can be
 * @param resetAfter how long until the bucket is full again
 */
public record RateLimitResult(boolean allowed, long limit, long remaining, Optional<Duration> retryAfter, Duration resetAfter) {}
