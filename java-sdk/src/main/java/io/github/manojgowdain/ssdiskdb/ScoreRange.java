package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonObject;

/**
 * Selects sorted-set members by score. A bound is a number, {@code -inf} or {@code +inf}, and excludes
 * the number itself with {@code (} in front, as in {@code (5}.
 *
 * @param min the lowest score
 * @param max the highest score
 * @param offset how many matching members to skip
 * @param count how many to return at most, or null for all
 */
public record ScoreRange(String min, String max, int offset, Integer count) {
    /** Every member. */
    public static final ScoreRange ALL = of("-inf", "+inf");

    /**
     * Members between two bounds.
     *
     * @param min the lowest score, a number or text
     * @param max the highest score, a number or text
     * @return the range
     */
    public static ScoreRange of(Object min, Object max) {
        return new ScoreRange(String.valueOf(min), String.valueOf(max), 0, null);
    }

    /**
     * Only a part of the matching members.
     *
     * @param offset how many to skip
     * @param count how many to return at most
     * @return a changed copy
     */
    public ScoreRange page(int offset, int count) {
        return new ScoreRange(min, max, offset, count);
    }

    JsonObject json(boolean withScores) {
        JsonObject json = new JsonObject();
        json.addProperty("offset", offset);
        if (count != null) {
            json.addProperty("count", count);
        }
        json.addProperty("withScores", withScores);
        return json;
    }
}
