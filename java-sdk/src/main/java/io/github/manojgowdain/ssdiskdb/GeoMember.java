package io.github.manojgowdain.ssdiskdb;

/**
 * A place in a geospatial key.
 *
 * @param longitude degrees east
 * @param latitude degrees north
 * @param member its name
 */
public record GeoMember(double longitude, double latitude, String member) {}
