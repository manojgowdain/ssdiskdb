package io.github.manojgowdain.ssdiskdb;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.protobuf.DynamicMessage;
import com.sun.net.httpserver.HttpServer;
import io.grpc.Grpc;
import io.grpc.Metadata;
import io.grpc.Server;
import io.grpc.ServerCall;
import io.grpc.ServerCallHandler;
import io.grpc.ServerInterceptor;
import io.grpc.ServerInterceptors;
import io.grpc.ServerServiceDefinition;
import io.grpc.Status;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import io.grpc.stub.ServerCalls;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** The client against fakes in this process. */
@Timeout(60)
class TransportTest {
    /** Answers Call with a function of "method args", which may throw, and notes what it was sent. */
    static final class Fake implements AutoCloseable {
        final Queue<String> calls = new ConcurrentLinkedQueue<>();
        final Set<Object> peers = ConcurrentHashMap.newKeySet();
        final Queue<Metadata> headers = new ConcurrentLinkedQueue<>();
        final Server server;

        Fake(int port, Function<String, String> answer) throws IOException {
            var service = ServerServiceDefinition.builder("ssdiskdb.v1.SSDiskDB")
                    .addMethod(GrpcWire.HANDSHAKE, ServerCalls.asyncUnaryCall((request, out) -> {
                        out.onNext(GrpcWire.message(GrpcWire.output("Handshake"), "accepted", true, "server_version", "1.2.3"));
                        out.onCompleted();
                    }))
                    .addMethod(GrpcWire.CALL, ServerCalls.asyncUnaryCall((DynamicMessage request, io.grpc.stub.StreamObserver<DynamicMessage> out) -> {
                        String call = GrpcWire.field(request, "method") + " " + GrpcWire.field(request, "args_json");
                        calls.add(call);
                        try {
                            out.onNext(GrpcWire.message(GrpcWire.output("Call"), "result_json", answer.apply(call)));
                            out.onCompleted();
                        } catch (RuntimeException e) {
                            out.onError(e);
                        }
                    }))
                    .build();
            ServerInterceptor note = new ServerInterceptor() {
                @Override
                public <Q, A> ServerCall.Listener<Q> interceptCall(ServerCall<Q, A> call, Metadata sent, ServerCallHandler<Q, A> next) {
                    peers.add(call.getAttributes().get(Grpc.TRANSPORT_ATTR_REMOTE_ADDR));
                    headers.add(sent);
                    return next.startCall(call, sent);
                }
            };
            server = NettyServerBuilder.forAddress(new InetSocketAddress(InetAddress.getLoopbackAddress(), port))
                    .addService(ServerInterceptors.intercept(service, note))
                    .build()
                    .start();
        }

        String url() {
            return "ssdiskdb://key@127.0.0.1:" + server.getPort() + "/app";
        }

        @Override
        public void close() throws InterruptedException {
            server.shutdownNow().awaitTermination(10, TimeUnit.SECONDS);
        }
    }

    private static SSDiskDBException.Connection lost(Runnable call) {
        return assertThrows(SSDiskDBException.Connection.class, call::run);
    }

    @Test
    void requests() throws Exception {
        try (Fake fake = new Fake(0, call -> call.startsWith("get") ? "{\"$ssdb\":\"undefined\"}" : "true"); SSDiskDB db = SSDiskDB.connect(fake.url())) {
            assertEquals("1.2.3", db.serverVersion().orElseThrow());
            assertTrue(db.get("k").isEmpty());
            assertTrue(db.set("k", new byte[] {1}, SetOptions.create().ttl(Duration.ofSeconds(1))));
            assertEquals(List.of("get [\"k\"]", "set [\"k\",{\"$ssdb\":\"buffer\",\"base64\":\"AQ==\"},{\"ttl\":1000}]"), List.copyOf(fake.calls));
            for (Metadata headers : fake.headers) {
                assertEquals("Bearer key", headers.get(Metadata.Key.of("authorization", Metadata.ASCII_STRING_MARSHALLER)));
                assertEquals("app", headers.get(Metadata.Key.of("x-ssdiskdb-server-id", Metadata.ASCII_STRING_MARSHALLER)));
            }
            assertThrows(IllegalArgumentException.class, () -> db.set("k", "\ud800"));
        }
    }

    @Test
    void statusCodes() throws Exception {
        var codes = Map.of(Status.INVALID_ARGUMENT, 400, Status.RESOURCE_EXHAUSTED, 413, Status.INTERNAL, 500, Status.FAILED_PRECONDITION, 500);
        for (var code : codes.entrySet()) {
            try (Fake fake = refusing(code.getKey()); SSDiskDB db = SSDiskDB.connect(fake.url())) {
                var error = assertThrows(SSDiskDBException.Operation.class, () -> db.get("k"));
                assertEquals("get " + code.getValue() + " no such luck, <redacted>", error.action() + " " + error.status() + " " + error.getMessage());
                assertEquals(1, fake.calls.size());
            }
        }
        for (Status code : List.of(Status.UNAUTHENTICATED, Status.PERMISSION_DENIED)) {
            try (Fake fake = refusing(code); SSDiskDB db = SSDiskDB.connect(fake.url())) {
                assertThrows(SSDiskDBException.Authentication.class, () -> db.get("k"));
            }
        }
    }

    private static Fake refusing(Status status) throws IOException {
        return new Fake(0, call -> {
            throw status.withDescription("no such luck, key").asRuntimeException();
        });
    }

    @Test
    void onlyReadsAreRepeated() throws Exception {
        try (Fake fake = refusing(Status.UNAVAILABLE); SSDiskDB db = SSDiskDB.connect(fake.url())) {
            assertFalse(lost(() -> db.get("k")).isOutcomeUnknown());
            assertEquals(2, fake.calls.size());
            assertTrue(lost(() -> db.incr("k")).isOutcomeUnknown());
            assertEquals(3, fake.calls.size());
        }
    }

    @Test
    void timeouts() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        Fake slow = new Fake(0, call -> {
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return "1";
        });
        try (slow; SSDiskDB db = SSDiskDB.builder(slow.url()).timeout(Duration.ofSeconds(2)).connect()) {
            var write = lost(() -> db.incr("k"));
            assertTrue(write.isTimeout() && write.isOutcomeUnknown());
            var read = lost(() -> db.get("k"));
            assertTrue(read.isTimeout() && !read.isOutcomeUnknown());
            release.countDown();
            db.handshake(); // The connection stays usable.
        }
    }

    @Test
    void oneConnectionUnderLoad() throws Exception {
        try (Fake fake = new Fake(0, call -> "1"); SSDiskDB db = SSDiskDB.connect(fake.url())) {
            var pool = Executors.newFixedThreadPool(32);
            List<Future<Long>> answers = new ArrayList<>();
            for (int i = 0; i < 1000; i++) {
                answers.add(pool.submit(() -> db.incr("k")));
            }
            for (Future<Long> answer : answers) {
                assertEquals(1, answer.get());
            }
            pool.shutdown();
            assertEquals(1000, fake.calls.size());
            assertEquals(1, fake.peers.size());
        }
    }

    @Test
    void reconnects() throws Exception {
        Fake first = new Fake(0, call -> "1");
        try (SSDiskDB db = SSDiskDB.connect(first.url())) {
            db.incr("k");
            int port = first.server.getPort();
            first.close();
            // Once the client has noticed, a write that cannot leave is not in doubt.
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            while (lost(() -> db.incr("k")).isOutcomeUnknown()) {
                assertTrue(System.nanoTime() < deadline);
            }
            assertFalse(lost(() -> db.incr("k")).isTimeout());
            Fake second = new Fake(port, call -> "2");
            assertEquals(2, db.incr("k")); // at once, without waiting for a backoff
            second.close();
        }
    }

    @Test
    void close() throws Exception {
        CountDownLatch called = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try (Fake fake = new Fake(0, call -> {
            called.countDown();
            try {
                release.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return "1";
        })) {
            SSDiskDB db = SSDiskDB.connect(fake.url());
            var pool = Executors.newSingleThreadExecutor();
            Future<SSDiskDBException.Connection> waiting = pool.submit(() -> lost(() -> db.incr("k")));
            called.await();
            db.close();
            assertTrue(waiting.get(10, TimeUnit.SECONDS).isOutcomeUnknown());
            db.close();
            assertThrows(IllegalStateException.class, () -> db.get("k"));
            release.countDown();
            pool.shutdown();
        }
    }

    @Test
    void unreachable() throws Exception {
        int free;
        try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            free = socket.getLocalPort();
        }
        for (Transport transport : List.of(Transport.GRPC, Transport.HTTP)) {
            try (SSDiskDB db = SSDiskDB.builder("ssdiskdb://key@127.0.0.1:" + free + "/app").transport(transport).build()) {
                var error = lost(() -> db.incr("k"));
                assertFalse(error.isOutcomeUnknown() || error.isTimeout(), error.toString());
            }
        }
    }

    @Test
    void interrupted() throws Exception {
        try (Fake fake = new Fake(0, call -> "1"); SSDiskDB db = SSDiskDB.connect(fake.url())) {
            Thread.currentThread().interrupt();
            lost(() -> db.get("k"));
            assertTrue(Thread.interrupted());
            assertEquals(1, db.incr("k"));
        }
    }

    /** An HTTP server that gives these answers ("status|body", or "" to drop the connection) in turn. */
    private static HttpServer http(Queue<String> requests, String... answers) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        Queue<String> queue = new ConcurrentLinkedQueue<>(List.of(answers));
        server.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            requests.add(exchange.getRequestURI() + " " + exchange.getRequestHeaders().getFirst("x-api-key") + " "
                    + exchange.getRequestHeaders().getFirst("x-server-id") + " " + body);
            String answer = queue.isEmpty() ? "404|not found" : queue.remove();
            if (!answer.isEmpty()) {
                byte[] text = answer.substring(4).getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(Integer.parseInt(answer.substring(0, 3)), text.length);
                exchange.getResponseBody().write(text);
            }
            exchange.close();
        });
        server.start();
        return server;
    }

    @Test
    void httpRequestsAndErrors() throws Exception {
        Queue<String> requests = new ConcurrentLinkedQueue<>();
        HttpServer server = http(requests, "200|{\"result\":{\"$ssdb\":\"undefined\"}}", "400|RPC Error: not an integer, key", "403|Invalid key",
                "502|proxy", "200|<html>", "", "200|{\"result\":true}", "", "404|not found");
        String url = "ssdiskdb://key@127.0.0.1:" + server.getAddress().getPort() + "/app";
        try (SSDiskDB db = SSDiskDB.builder(url).transport(Transport.HTTP).build()) {
            assertTrue(db.get("k").isEmpty());
            assertEquals("/api/rpc key app {\"action\":\"get\",\"args\":[\"k\"],\"wire\":2}", requests.peek());
            var refused = assertThrows(SSDiskDBException.Operation.class, () -> db.incr("k"));
            assertEquals("400 not an integer, <redacted>", refused.status() + " " + refused.getMessage());
            assertThrows(SSDiskDBException.Authentication.class, () -> db.get("k"));
            assertTrue(lost(() -> db.incr("k")).isOutcomeUnknown());
            assertEquals(SSDiskDBException.class, assertThrows(SSDiskDBException.class, () -> db.get("k")).getClass());
            assertTrue(db.exists("k")); // repeated after a dropped connection
            assertTrue(lost(() -> db.incr("k")).isOutcomeUnknown()); // not repeated
            assertEquals(8, requests.size());
        } finally {
            server.stop(0);
        }
    }
}
