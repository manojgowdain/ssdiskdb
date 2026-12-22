package io.github.manojgowdain.ssdiskdb;

/** How a client talks to the server. */
public enum Transport {
    /** gRPC, the default for {@code ssdiskdb://} URLs; the server's port is 8972. */
    GRPC,
    /** The HTTP API without encryption; the server's port is 8971. */
    HTTP,
    /** The HTTP API with TLS. */
    HTTPS
}
