// Go SDK against a running server, over gRPC and HTTP. Used by ../test_image.py.
// Environment: SSDB_HTTP, SSDB_GRPC (host:port), SSDB_ID, SSDB_KEY.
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

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	id, key := os.Getenv("SSDB_ID"), os.Getenv("SSDB_KEY")
	for _, t := range []struct {
		name, host string
		transport  ssdiskdb.Transport
	}{{"grpc", os.Getenv("SSDB_GRPC"), ssdiskdb.GRPC}, {"http", os.Getenv("SSDB_HTTP"), ssdiskdb.HTTP}} {
		db, err := ssdiskdb.Connect(ctx, "ssdiskdb://"+key+"@"+t.host+"/"+id, ssdiskdb.WithTransport(t.transport))
		must(err)
		k := func(s string) string { return "go:" + t.name + ":" + s }
		_, err = db.Set(ctx, k("user"), map[string]string{"name": "Asha"}, ssdiskdb.TTL(time.Minute))
		must(err)
		user, err := ssdiskdb.GetAs[map[string]string](ctx, db, k("user"))
		must(err)
		if user["name"] != "Asha" {
			log.Fatalf("%s: got %v", t.name, user)
		}
		before, err := db.Incr(ctx, k("n"))
		must(err)
		after, err := db.Incr(ctx, k("n"))
		must(err)
		if after != before+1 {
			log.Fatalf("%s: incr %v then %v", t.name, before, after)
		}
		if _, err := ssdiskdb.GetAs[string](ctx, db, k("missing")); !errors.Is(err, ssdiskdb.ErrNotFound) {
			log.Fatalf("%s: missing key: %v", t.name, err)
		}
		must(db.Close())
		if bad, err := ssdiskdb.Connect(ctx, "ssdiskdb://wrong-key@"+t.host+"/"+id, ssdiskdb.WithTransport(t.transport)); err == nil {
			_ = bad.Close()
			log.Fatalf("%s: a wrong key was accepted", t.name)
		}
		fmt.Printf("go %s: ok\n", t.name)
	}
}
