package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonObject;
import java.time.Duration;

/**
 * A token-bucket limit for {@link SSDiskDB#rateLimit}.
 *
 * @param limit the requests per period
 * @param period the period
 * @param burst the most requests at once; null for {@code limit}
 * @param cost how many requests this one counts as; 0 checks without counting
 */
public record RateLimit(int limit, Duration period, Integer burst, int cost) {
    /**
     * {@code limit} requests per {@code period}.
     *
     * @param limit the requests
     * @param period the period
     * @return the limit
     */
    public static RateLimit of(int limit, Duration period) {
        return new RateLimit(limit, period, null, 1);
    }

    JsonObject json() {
        JsonObject json = new JsonObject();
        json.addProperty("limit", limit);
        json.addProperty("period", SSDiskDB.milliseconds(period));
        if (burst != null) {
            json.addProperty("burst", burst);
        }
        json.addProperty("cost", cost);
        return json;
    }
}
