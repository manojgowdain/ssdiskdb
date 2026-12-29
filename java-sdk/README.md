# SSDiskDB client for Java

> It works with SSDiskDB 0.5 servers and the 1.0 [preview](https://ssdiskdb.manojgowda.in/docs/ssdiskdb-1-0/).

A client for [SSDiskDB](https://github.com/manojgowdain/ssdiskdb), a disk-based key-value database with Redis-like data types.

It is a remote client only: it talks to a running server over gRPC (port 8972 by default), or over its HTTP API if you ask for it. It contains no database engine. It needs Java 25 or newer.

## Install

It is **not on Maven Central yet**. Until then, build it from this repository and install it into your local Maven repository: `mvn -f java-sdk/pom.xml install -DskipTests`. Then:

```xml
<dependency>
  <groupId>io.github.manojgowdain</groupId>
  <artifactId>ssdiskdb</artifactId>
  <version>1.0.0</version>
</dependency>
```

It brings gRPC (with its own copy of Netty), protobuf and Gson.

## Connect

Register your application on the server machine. `my-app` is the server ID, which names your namespace; the command prints the API key.

```bash
ssdiskdb server add my-app
ssdiskdb start
```

```java
import io.github.manojgowdain.ssdiskdb.SSDiskDB;
import io.github.manojgowdain.ssdiskdb.SetOptions;
import java.time.Duration;

public class Example {
    record User(String name) {}

    public static void main(String[] args) {
        try (SSDiskDB db = SSDiskDB.connect("ssdiskdb://<api-key>@localhost:8972/my-app")) {
            db.set("user:1", new User("Asha"), SetOptions.create().ttl(Duration.ofMinutes(1)));
            db.get("user:1", User.class).ifPresentOrElse(
                    user -> System.out.println(user.name()),
                    () -> System.out.println("no such user"));
        }
    }
}
```

`SSDiskDB.connect` checks the server and the API key at once; `builder(url).build()` only connects on the first call. Many threads may use a client at once and share its one connection: create one, keep it, and close it when the application ends. A broken gRPC connection is opened again by the next call. Calls wait for the answer, which suits virtual threads.

| URL | Meaning |
| --- | --- |
| `ssdiskdb://<api-key>@<host>/<server-id>` | gRPC with TLS on port 443: a public address. |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | gRPC to that port (the server's is 8972). TLS, except to this computer; `?tls=true` or `?tls=false` at the end overrides it. |
| `ssdiskdb://…` with `.transport(Transport.HTTP)` or `Transport.HTTPS` | The HTTP API; the server's port is 8971. Without a port, 443 for HTTPS and 80 for HTTP. |
| `ssdiskdb+grpc://…`, `ssdiskdb+http://…`, `ssdiskdb+https://…` | The 0.x forms: ports 8972 and 8971 unless given, and TLS with `+https` only. |
| `https://<host>:<port>` with `.apiKey(…)` and `.serverId(…)` | HTTPS, also for a path behind a proxy. |

Without TLS the API key and the data are not encrypted: use that on a trusted network only. The API key is part of the URL, so read the URL from the environment or a secret store and keep it out of your source code. The client never puts the key in an exception or in `toString()`.

```java
SSDiskDB db = SSDiskDB.builder(System.getenv("SSDISKDB_URL"))
        .transport(Transport.HTTPS)
        .timeout(Duration.ofSeconds(5)) // per call; 30 seconds unless set
        .rootCertificates(Files.readAllBytes(Path.of("private-ca.pem"))) // instead of the JVM's
        .connect();
```

Other options: `apiKey`, `serverId`, `connectTimeout` (5 seconds unless set) and `keyManagers` (a client certificate).

## Operations

Methods are named after the server's operations: `hset`, `zrange`, `lpush`, `sadd`, `xadd`, `jsonset` and so on. A missing key, field, member or path is an empty `Optional`.

```java
long views = db.incr("views");

db.hset("profile", "role", "admin");
Map<String, Value> profile = db.hgetall("profile");

db.zset("scores", "asha", 10);
List<ScoredMember> top = db.zrevrangeWithScores("scores", 0, 9);
List<String> aboveFive = db.zrangebyscore("scores", ScoreRange.of("(5", "+inf"));

db.rpush("jobs", "resize", "upload");
Optional<Value> job = db.lpop("jobs");

for (String key : db.scanIter(ScanOptions.create().match("user:*"))) {
    System.out.println(key);
}

// All or nothing, and only if the check holds:
AtomicResult result = db.atomic(
        List.of(Check.equalTo("stock", 5)),
        Operation.incr("stock", -1),
        Operation.set("order:1", "reserved"));

boolean swapped = db.cas("version", 1, 2);     // compare and set
boolean created = db.cas("version", null, 1);  // only if it does not exist

// Rate limiting: 100 requests a minute per user (token bucket)
RateLimitResult answer = db.rateLimit("api:user:1", RateLimit.of(100, Duration.ofMinutes(1)));
if (!answer.allowed()) {
    System.out.println("too many requests, retry in " + answer.retryAfter().orElseThrow());
}
```

Things to know:

- Store null, booleans, numbers, text, `byte[]`, arrays, collections, maps with text keys, and your own classes and records, which are stored by their fields as [Gson](https://github.com/google/gson) does. Values come back as `Value`, with `asString()`, `asLong()`, `asMap()` and so on; `value.to(User.class)` and `get(key, User.class)` convert them to your classes.
- `byte[]` comes back unchanged as the whole value of a string key, hash field or JSON document. The server does not keep bytes **inside** lists, sets, stream fields or objects. Encode them yourself there, for example with `Base64`.
- The server's numbers are doubles. An integer that would be rounded (above 2^53 - 1) is an `IllegalArgumentException`; store it as text. The number 5.0 comes back as 5.
- `ttl` returns `SSDiskDB.NO_EXPIRY` for a key that never expires.
- `mset`, `mget`, `mdelete`, `batch`, `cas` and the keys of `atomic` work on string keys (and hash fields in `atomic`), not on lists, sets and so on.
- `MULTI`/`EXEC` is not available to remote clients. Use `atomic`.
- Job queues, topics, locks, leader election and Pub/Sub are not in this client yet. The other clients and the server's [HTTP API](https://ssdiskdb.manojgowda.in/docs/api/) have them.
- `flush` and `flushall` delete your namespace only.

## Errors

| Exception | Meaning |
| --- | --- |
| `SSDiskDBException.Authentication` | The server refused the API key or server ID. |
| `SSDiskDBException.Operation` | The server refused or failed the operation; `status()` is 400 for a mistake in the request, 413 for a request over the server's limits, otherwise 500. |
| `SSDiskDBException.Connection` | The server is unreachable, or the connection failed, timed out (`isTimeout()`) or was interrupted. |
| `SSDiskDBException` | The base class of these; by itself, the answer cannot be read. |
| `IllegalArgumentException` | The URL, an option or a value is wrong. |
| `IllegalStateException` | The client is closed, or a `Value` is of another type than you asked for. |

If the connection fails after a write was sent, nobody can tell whether the server applied it. The client does not repeat it: `isOutcomeUnknown()` is true, and you decide. A read that loses its connection is repeated once.

## Build and test

```bash
mvn verify   # unit tests, and the JARs with classes, sources and Javadoc
SSDISKDB_TEST_URL="ssdiskdb://<api-key>@localhost:8972/sdk-test" mvn test
```

The second command also runs the integration tests, which **delete everything in that URL's namespace**; `SSDISKDB_TEST_TRANSPORT=http` with the HTTP port runs them over HTTP. `../test/java` is a separate application that uses the built JAR.

`data.binpb` in the resources is the compiled `proto/ssdiskdb/v1/data.proto` of the repository, written by `python python-sdk/scripts/generate_proto.py`.

## License

Apache-2.0
