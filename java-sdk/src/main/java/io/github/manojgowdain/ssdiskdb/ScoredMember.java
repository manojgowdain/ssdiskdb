package io.github.manojgowdain.ssdiskdb;

/**
 * A member of a sorted set.
 *
 * @param member the member
 * @param score its score
 */
public record ScoredMember(String member, double score) {}
