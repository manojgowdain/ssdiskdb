package io.github.manojgowdain.ssdiskdb;

/** A unit of distance. */
public enum GeoUnit {
    /** Meters. */
    METERS("m"),
    /** Kilometers. */
    KILOMETERS("km"),
    /** Miles. */
    MILES("mi");

    final String wire;

    GeoUnit(String wire) {
        this.wire = wire;
    }
}
