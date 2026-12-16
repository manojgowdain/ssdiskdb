---
title: "SSDiskDB Go Client: Install, Connect and Use It"
description: "The SSDiskDB client for Go 1.21 and newer: connect with an ssdiskdb:// address, call every operation with a context, decode into your types, handle errors."
keywords: ["SSDiskDB Go","Go key value database client","SSDiskDB golang","go get ssdiskdb","Go persistent cache client","SSDiskDB Go SDK"]
slug: /sdks/go/
sidebar_position: 3
---

The Go client talks to an SSDiskDB server over HTTP or HTTPS. It has every data operation, takes a `context.Context` on every call, returns errors that work with `errors.Is` and `errors.As`, and uses only the standard library. It needs Go 1.21 or newer.

| Module | Version | Reference | Works with |
| --- | --- | --- | --- |
| [`github.com/manojgowdain/ssdiskdb-go`](https://github.com/manojgowdain/ssdiskdb-go) | v0.1.0 | [pkg.go.dev](https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go) | SSDiskDB 0.4.1 and newer; operations added in 0.5 need a 0.5 server |

Its CI checks Go 1.21 and the latest Go, and runs the integration tests and examples against a real server; the Go examples in this documentation are compiled there too. Until 1.0, a minor version may change the API; the [changelog](https://github.com/manojgowdain/ssdiskdb-go/blob/main/CHANGELOG.md) says how.

New to SSDiskDB? [Get started in Go](/guides/get-started-go/) walks from installing the server to a working program. On every other page of these docs, choose the **Go** tab once and the whole site shows Go.

## Install {#install}

```bash
go get github.com/manojgowdain/ssdiskdb-go@latest
```

```go
import ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
```

Runnable programs are in the repository's [`examples/`](https://github.com/manojgowdain/ssdiskdb-go/tree/main/examples) folder.

You also need a running server: `ssdiskdb start`, or the [background service](/guides/run-in-background/) the install script sets up.

## Connect {#connect}

Create a server ID on the database server. It prints the API key:

```bash
ssdiskdb server add my-app
```

```go
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

type User struct {
	Name string `json:"name"`
}

func main() {
	ctx := context.Background()
	db, err := ssdiskdb.Connect(ctx, "ssdiskdb://"+os.Getenv("API_KEY")+"@localhost:8971/my-app")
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

`Connect` checks the server and the API key straight away; `New` takes the same arguments and connects on the first call. A `Client` is safe for concurrent use: create one and share it.

| Address | Meaning |
| --- | --- |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | HTTP. Use it on a network you trust. |
| `ssdiskdb+https://<api-key>@<host>:<port>/<server-id>` | HTTPS, for a server with a [TLS certificate](/security/tls/). |
| `https://<host>:<port>/<path>` with `WithAPIKey` and `WithServerID` | HTTPS behind a proxy that serves SSDiskDB under a path. |

The port is 8971 if you leave it out. Options: `WithTimeout` (per call, 30 seconds unless set, on top of the context), `WithTLSConfig`, `WithHTTPClient`, `WithAPIKey`, `WithServerID`.

## Operations {#operations}

Methods have the names of the server's operations: `HSet`, `ZRange`, `LPush`, `SAdd`, `XAdd`, `JSONSet` and so on. The [API reference](/api/) shows the Go call for each one.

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

// All or nothing, and only if the check holds
result, err := db.Atomic(ctx,
	[]ssdiskdb.Check{ssdiskdb.CheckEquals("stock", 5)},
	ssdiskdb.IncrOp("stock", -1),
	ssdiskdb.SetOp("order:1", "reserved"),
)

swapped, err := db.Cas(ctx, "version", 1, 2)                // compare and set
created, err := db.Cas(ctx, "version", ssdiskdb.Missing, 1) // only if it does not exist
```

Things to know:

- Store anything `encoding/json` can marshal. Values come back as `nil`, `bool`, `float64`, `string`, `[]byte`, `[]any` or `map[string]any`; `Decode[T]` and `GetAs[T]` convert them to your types.
- `[]byte` comes back unchanged as the whole value of a key, a hash field or a JSON document. Inside lists, sets, stream fields and objects the server does not keep bytes: encode them yourself there.
- Numbers are `float64` on the server. An integer that would be rounded is an error; store it as a string.
- Methods that return one value return `ErrNotFound` when it is missing. `MGet` and `HMGet` put `nil` in its place.
- `Flush` and `FlushAll` delete your server ID's namespace only.

## Errors {#errors}

| Error | Meaning |
| --- | --- |
| `ErrNotFound` | The key, field, member or path does not exist. |
| `ErrAuthentication` | The server refused the API key or server ID. |
| `ErrInvalidConfig` | The address or an option is wrong. |
| `*OperationError` | The server refused or failed the operation. `Status` is 400 for a mistake in the request, otherwise 500. |
| `*ConnectionError` | The server can't be reached, or the connection failed, timed out or was cancelled. It wraps the cause. |

If the connection fails after a write was sent, nobody can know whether the server applied it. The client does not send it again: it returns a `*ConnectionError` with `OutcomeUnknown` set, and you decide. A read that fails on a reused connection is repeated once.

## Or use go-redis {#redis}

The server also speaks the Redis protocol, and go-redis sees the same keys when it signs in with the same server ID:

```go
options, err := redis.ParseURL("redis://my-app:" + os.Getenv("API_KEY") + "@localhost:6379") // github.com/redis/go-redis/v9
client := redis.NewClient(options)
```

go-redis v9 was tested against SSDiskDB 0.5: pipelines, transactions with `Watch` and Pub/Sub work. Lua scripts do not. See [Redis compatibility](/resp/#go-redis).

## Related documentation {#related}

- [Package reference on pkg.go.dev](https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go) and the [source repository](https://github.com/manojgowdain/ssdiskdb-go)
- [API reference: every operation in Go](/api/)
- [Python client](/sdks/python/)
- [Node.js client](/sdks/nodejs/)
- [Authentication and API keys](/security/authentication/)
- [HTTP API](/rest-api/)
