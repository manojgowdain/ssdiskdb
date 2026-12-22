package io.github.manojgowdain.ssdiskdb;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.security.GeneralSecurityException;
import java.time.Duration;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.TrustManager;

/** The HTTP API ({@code POST /api/rpc}), over HTTP or HTTPS. */
final class HttpWire implements Wire {
    private final Target target;
    private final Duration timeout;
    private final String base;
    private final HttpClient client;
    private volatile boolean closed;

    HttpWire(Target target, Duration timeout, Duration connectTimeout, TrustManager[] trust, KeyManager[] keys) {
        this.target = target;
        this.timeout = timeout;
        this.base = (target.secure() ? "https://" : "http://") + target.address() + target.path();
        HttpClient.Builder builder = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(connectTimeout);
        if (trust != null || keys != null) {
            try {
                SSLContext context = SSLContext.getInstance("TLS");
                context.init(keys, trust, null);
                builder.sslContext(context);
            } catch (GeneralSecurityException e) {
                throw new IllegalArgumentException("cannot use the certificates: " + e.getMessage(), e);
            }
        }
        this.client = builder.build();
    }

    @Override
    public JsonElement call(boolean write, String action, JsonArray args) {
        JsonObject body = new JsonObject();
        body.addProperty("action", action);
        body.add("args", args);
        body.addProperty("wire", 2);
        JsonElement result = send(write, action, "/api/rpc", body).get("result");
        if (result == null) {
            throw foreign(null);
        }
        return result;
    }

    @Override
    public String handshake() {
        JsonElement version = send(false, "handshake", "/api/handshake", null).get("server_version");
        return version == null || !version.isJsonPrimitive() ? "" : version.getAsString();
    }

    @Override
    public void heartbeat() {
        JsonObject body = new JsonObject();
        body.addProperty("serverId", target.serverId());
        send(false, "heartbeat", "/api/heartbeat", body);
    }

    private JsonObject send(boolean write, String action, String path, JsonObject body) {
        if (closed) {
            throw new IllegalStateException("the client is closed");
        }
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(base + path))
                .header("x-api-key", target.apiKey())
                .header("x-server-id", target.serverId())
                .header("content-type", "application/json");
        if (timeout != null) {
            request.timeout(timeout);
        }
        // toString() of a JsonObject writes nulls, which the wire format needs.
        HttpRequest ready = body == null ? request.build() : request.POST(HttpRequest.BodyPublishers.ofString(body.toString())).build();
        HttpResponse<String> response;
        try {
            response = exchange(ready);
        } catch (SSDiskDBException.Connection e) {
            // The server may have closed the reused connection. Only a read may be repeated.
            if (write || e.isTimeout() || !e.isOutcomeUnknown() || Thread.currentThread().isInterrupted()) {
                throw settle(e, write);
            }
            try {
                response = exchange(ready);
            } catch (SSDiskDBException.Connection again) {
                throw settle(again, false);
            }
        }
        int status = response.statusCode();
        String text = target.redact(response.body()).strip();
        if (status == 200) {
            try {
                return JsonParser.parseString(response.body()).getAsJsonObject();
            } catch (JsonParseException | IllegalStateException e) {
                throw foreign(e);
            }
        }
        if (status == 403) {
            throw new SSDiskDBException.Authentication(text);
        }
        if (status >= 502 && status <= 504) {
            // SSDiskDB does not use these: a proxy lost the server.
            throw new SSDiskDBException.Connection("a proxy answered with HTTP status " + status, false, write, null);
        }
        throw new SSDiskDBException.Operation(action, status, text.replaceFirst("^RPC Error: ", ""));
    }

    /** A failure of a read is never in doubt. */
    private static SSDiskDBException.Connection settle(SSDiskDBException.Connection e, boolean write) {
        return new SSDiskDBException.Connection(e.getMessage(), e.isTimeout(), write && e.isOutcomeUnknown(), e.getCause());
    }

    /** Fails with {@code isOutcomeUnknown} if the request may have reached the server, also for a read. */
    private HttpResponse<String> exchange(HttpRequest request) {
        try {
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new SSDiskDBException.Connection("the thread was interrupted", false, true, e);
        } catch (IOException e) {
            boolean unsent = e instanceof ConnectException || e instanceof HttpConnectTimeoutException || e instanceof SSLHandshakeException;
            String why = target.redact(e.getMessage() == null ? e.toString() : e.getMessage());
            throw new SSDiskDBException.Connection(
                    "the connection to " + target.address() + " failed: " + why, e instanceof HttpTimeoutException, !unsent, e);
        }
    }

    private static SSDiskDBException foreign(Throwable cause) {
        return new SSDiskDBException("this is not an SSDiskDB server; check the host and the HTTP port", cause);
    }

    @Override
    public void close() {
        closed = true; // The JDK closes idle connections of a client that is no longer used.
    }
}
