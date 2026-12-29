# SSDiskDB client for Go

> **Coming from 0.1?** `ssdiskdb://` now means gRPC: change port 8971 to **8972** in the address, or
> write `ssdiskdb+http://` to stay on HTTP. To keep the old client: `go get github.com/manojgowdain/ssdiskdb-go@v0.1.0`.
> It works with SSDiskDB 0.5 servers and the 1.0 [preview](https://ssdiskdb.manojgowda.in/docs/ssdiskdb-1-0/).

> Published as [`github.com/manojgowdain/ssdiskdb-go`](https://github.com/manojgowdain/ssdiskdb-go) ([pkg.go.dev](https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go)). This folder is the working copy that this repository's tests and documentation use; releases are made from that repository.

A small client for [SSDiskDB](https://github.com/manojgowdain/ssdiskdb), a disk-based key-value database with Redis-like data types.

- Go 1.23 or newer; gRPC and protobuf are the only dependencies.
- A `context.Context` on every call, and errors that work with `errors.Is` and `errors.As`.

It talks to the server over gRPC (port 8972 by default), or over its HTTP API if you ask for it. The embedded mode of the Node.js package, where the database runs inside your process, does not exist here: you need a running server.

## Install

```bash
go get github.com/manojgowdain/ssdiskdb-go
```

## Connect

Register your application on the server machine. `my-app` is the server ID, which names your namespace; the command prints the API key.

```bash
ssdiskdb server add my-app
ssdiskdb start
```

```go
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

type User struct {
	Name string `json:"name"`
}

func main() {
	ctx := context.Background()
	db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8972/my-app")
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	if _, err := db.Set(ctx, "user:1", User{Name: "Asha"}, ssdiskdb.TTL(time.Minute)); err != nil {
		log.Fatal(err)
	}
	user, err := ssdiskdb.GetAs[User](ctx, db, "user:1")
	switch {
	case errors.Is(err, ssdiskdb.ErrNotFound):
		fmt.Println("no such user")
	case err != nil:
		log.Fatal(err)
	default:
		fmt.Println(user.Name)
	}
}
```

`Connect` checks the server and the API key at once; `New` takes the same arguments and only connects on the first call. A `Client` is safe for concurrent use: create one and share it.

| URL | Meaning |
| --- | --- |
| `ssdiskdb://<api-key>@<host>/<server-id>` | gRPC with TLS on port 443: a public address. |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | gRPC to that port (the server's is 8972). TLS, except to this computer; `?tls=true` or `?tls=false` at the end overrides it. |
| `ssdiskdb://…` with `WithTransport(ssdiskdb.HTTP)` or `ssdiskdb.HTTPS` | The HTTP API; the server's port is 8971. Without a port, 443 for HTTPS and 80 for HTTP. |
| `ssdiskdb+grpc://…`, `ssdiskdb+http://…`, `ssdiskdb+https://…` | The 0.x forms still work: ports 8972 and 8971 unless given, and TLS with `+https` only. |
| `https://<host>:<port>` with `WithAPIKey` and `WithServerID` | HTTPS, also for a path behind a proxy. |

Without TLS the API key and the data are not encrypted: use that on a trusted network only.

Options: `WithTransport`, `WithTimeout` (per call, 30 seconds by default, in addition to the context), `WithTLSConfig`, `WithHTTPClient` (HTTP only), `WithAPIKey`, `WithServerID`.

A gRPC client keeps one connection that all goroutines share, and opens it again when it breaks. `db.ServerVersion()` is the server's version after `Connect` (empty from a server before 1.0).

## Operations

Methods are named after the server's operations: `HSet`, `ZRange`, `LPush`, `SAdd`, `XAdd`, `JSONSet` and so on.

```go
n, err := db.Incr(ctx, "views")

err = db.HSet(ctx, "profile", "role", "admin")
profile, err := db.HGetAll(ctx, "profile") // map[string]any

err = db.ZSet(ctx, "scores", "asha", 10)
top, err := db.ZRevRangeWithScores(ctx, "scores", 0, 9)

it := db.ScanIter(ssdiskdb.ScanKeysOptions{Match: "user:*"})
for it.Next(ctx) {
	fmt.Println(it.Key())
}
err = it.Err()

// All or nothing, and only if the check holds:
result, err := db.Atomic(ctx,
	[]ssdiskdb.Check{ssdiskdb.CheckEquals("stock", 5)},
	ssdiskdb.IncrOp("stock", -1),
	ssdiskdb.SetOp("order:1", "reserved"),
)

swapped, err := db.Cas(ctx, "version", 1, 2)                // compare and set
created, err := db.Cas(ctx, "version", ssdiskdb.Missing, 1) // only if it does not exist

// Rate limiting: 100 requests a minute per user (token bucket)
check, err := db.RateLimit(ctx, "api:user:1", ssdiskdb.RateLimitOptions{Limit: 100, Period: time.Minute})
if err == nil && !check.Allowed {
	fmt.Printf("too many requests, retry in %v\n", check.RetryAfter)
}
```

Things to know:

- Store anything `encoding/json` can marshal. Values come back as `nil`, `bool`, `float64`, `string`, `[]byte`, `[]any` or `map[string]any`; `Decode[T]` and `GetAs[T]` convert them to your types.
- `[]byte` comes back unchanged as the whole value of a string key, hash field or JSON document. The server does not keep bytes **inside** lists, sets, stream fields or objects. Encode them yourself there, for example with base64.
- The server's numbers are `float64`. An integer that would be rounded is an error; store it as a string.
- Methods that return one value return `ErrNotFound` when it is missing. `MGet` and `HMGet` return `nil` in its place.
- `MSet`, `MGet`, `MDelete`, `Batch`, `Cas` and the keys of `Atomic` work on string keys (and hash fields in `Atomic`), not on lists, sets and so on.
- `MULTI`/`EXEC` is not available to remote clients. Use `Atomic`.
- `Flush` and `FlushAll` delete your namespace only.

## Queues, topics, locks and messages

These need a 1.0 server.

```go
// A job queue: a nil error completes the job, an error fails the attempt
emails := db.Queue("emails")
_, err = emails.Add(ctx, map[string]any{"to": "asha"}, ssdiskdb.QueueAddOptions{Attempts: 3, JobID: "welcome-asha"})
worker := emails.Process(ctx, func(ctx context.Context, job ssdiskdb.Job) (any, error) {
	fmt.Println(job.Data)
	return nil, nil
}, ssdiskdb.ProcessOptions{Concurrency: 4})
worker.Stop() // when your program ends: finishes the work in hand

// An event topic: every group gets every event
orders := db.Topic("orders")
_, err = orders.Group("billing").Create(ctx, "$") // "$": only new events, "0-0": all
_, err = orders.Publish(ctx, map[string]any{"id": 1})
entries, err := orders.Group("billing").Read(ctx, "worker-1", 10, time.Second)

// A lock, renewed until the function returns; ErrLockTaken if it stays taken for 5 seconds
err = db.WithLock(ctx, "invoice-42", 5*time.Second, ssdiskdb.LockOptions{}, func(ctx context.Context, lease ssdiskdb.Lease) error {
	fmt.Println(lease.Token) // a fencing token: higher for every new holder
	return nil
})

leader := db.ElectLeader(ctx, "scheduler", "worker-1", 15*time.Second) // leader.IsLeader()
err = leader.Stop(ctx)                                                 // steps down

receivers, err := db.Publish(ctx, "news.sport", []byte("goal"))
```

`Group.Consume` runs a handler for each event, and `Request` waits for one reply. This client can publish but not subscribe: subscribe with the Node.js client, a Redis library or `GET /v1/subscribe`.

## Errors

| Error | Meaning |
| --- | --- |
| `ErrNotFound` | The key, field, member or path does not exist. |
| `ErrAuthentication` | The server refused the API key or server ID. |
| `ErrInvalidConfig` | The URL or an option is wrong. |
| `*OperationError` | The server refused or failed the operation; `Status` is 400 for a mistake in the request, 413 for a request over the server's limits, otherwise 500. |
| `*ConnectionError` | The server is unreachable, or the connection failed, timed out or was cancelled. It wraps the cause. |

If the connection fails after a write was sent, nobody can tell whether the server applied it. The client does not repeat it: it returns a `*ConnectionError` with `OutcomeUnknown` set, and you decide. A read that loses its connection is repeated once.

## Or use an existing Redis library

The server can also speak the Redis protocol, so you may not need this package. The background service (`ssdiskdb service install`) opens a port for Redis clients, 6379 by default; otherwise start the server with one:

```bash
ssdiskdb start --resp-port 6379
```

```go
options, err := redis.ParseURL("redis://<server-id>:<api-key>@localhost:6379") // github.com/redis/go-redis/v9
client := redis.NewClient(options)
```

Which keys you see depends on how you sign in:

- `redis://<server-id>:<api-key>@localhost:6379` opens the namespace of that server ID: the **same keys** as this package with the same server ID. This needs SSDiskDB 0.5 or newer.
- The listener's own password (`redis://default:<password>@localhost:6379`; `ssdiskdb service url` prints it) opens the server's main keyspace. `redis://localhost:6379` without a password works only on a server started with `--resp-port` and no `--resp-password`; the background service always sets one. This package always works inside its server ID's namespace, so the two **do not see each other's keys**.

The server supports a subset of the Redis commands. Lua scripts (`EVAL`) are not supported, nor is anything built on them.

## Tests

```bash
go test ./...
SSDISKDB_TEST_URL="ssdiskdb://<api-key>@localhost:8972/sdk-test" go test ./...
```

The second form also runs the integration tests; `SSDISKDB_TEST_TRANSPORT=http` with the HTTP port runs them over HTTP. They **delete everything in that URL's namespace**.

`internal/pb` is generated from the repository's `proto/ssdiskdb/v1/data.proto` with protoc-gen-go v1.36.6 and protoc-gen-go-grpc v1.5.1.

## License

Apache-2.0
