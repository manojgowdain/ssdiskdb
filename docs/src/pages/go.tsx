import type { ReactNode } from "react";
import LanguageLanding, { commonFeatures, type LanguagePage } from "@site/src/components/LanguageLanding";

const page: LanguagePage = {
  tab: "go",
  name: "Go",
  title: "SSDiskDB for Go: Client, Guides and Examples",
  description: "Use SSDiskDB from Go: go get the client, connect with a context, store typed values with expiry, and find every guide, feature and API page shown in Go.",
  lead: <>A persistent key-value store and cache for Go services: typed values with generics, a context on every call, errors you can match with <code>errors.Is</code>, over gRPC, HTTP or HTTPS.</>,
  install: "go get github.com/manojgowdain/ssdiskdb-go",
  requirements: "Go 1.23+",
  codeLanguage: "go",
  quickStart: `package main

import (
	"context"
	"fmt"
	"log"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

type User struct {
	Name string \`json:"name"\`
}

func main() {
	ctx := context.Background()
	db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8972/my-app")
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	// Expires after 30 minutes
	if _, err := db.Set(ctx, "user:1", User{Name: "Asha"}, ssdiskdb.TTL(30*time.Minute)); err != nil {
		log.Fatal(err)
	}
	user, err := ssdiskdb.GetAs[User](ctx, db, "user:1")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(user.Name)

	views, err := db.Incr(ctx, "views")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(views)
}`,
  output: "Asha\n1",
  packageLinks: [
    { label: "pkg.go.dev", href: "https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go" },
    { label: "Source: ssdiskdb-go", href: "https://github.com/manojgowdain/ssdiskdb-go" },
    { label: "Go client reference", href: "/sdks/go/" },
  ],
  facts: [
    { term: "Package", value: "github.com/manojgowdain/ssdiskdb-go" },
    { term: "Version", value: "v1.0.0" },
    { term: "Needs", value: "Go 1.23+; brings gRPC and protobuf" },
    { term: "Talks to", value: "An SSDiskDB server over gRPC (default), HTTP or HTTPS" },
  ],
  start: [
    { title: "Get started in Go", to: "/guides/get-started-go/", text: "Server, API key and a working program in five minutes" },
    { title: "Go client reference", to: "/sdks/go/", text: "Every method, option, error and type" },
    { title: "Install the server", to: "/guides/how-to-install-ssdiskdb/", text: "Install scripts, the background service, Docker" },
    { title: "Connect over HTTPS", to: "/guides/how-to-enable-tls/#client", text: "ssdiskdb+https:// and WithTLSConfig" },
  ],
  features: commonFeatures,
  guides: [
    { title: "Cache API responses", to: "/guides/how-to-use-ssdiskdb-as-cache/", text: "A cache-aside getUser with GetAs and ErrNotFound" },
    { title: "Set expiry", to: "/guides/how-to-set-ttl-in-ssdiskdb/", text: "TTL, ExpireAt, Persist and KeepTTL" },
    { title: "Store JSON", to: "/guides/how-to-store-json/", text: "Structs in, structs out; JSONGet and JSONSet by path" },
    { title: "Use hashes", to: "/guides/how-to-use-hashes/", text: "HSet, HIncrBy and HGetAll" },
    { title: "Publish and subscribe", to: "/guides/how-to-use-pubsub/", text: "Channels through go-redis" },
    { title: "Back up to S3 or R2", to: "/guides/backup-to-s3/", text: "Schedules, encryption and restore" },
  ],
  redis: {
    library: "go-redis",
    text: "Point go-redis at SSDiskDB's Redis port with redis://my-app:<api-key>@localhost:6379: the same keys the Go client sees, with WATCH/MULTI, Pub/Sub and blocking pops. Lua scripts are not supported.",
  },
  articles: [
    { title: "Go cache-aside HTTP handler", to: "/blog/go-cache-aside-http-handler/", text: "A net/http handler with a shared client and deadlines" },
    { title: "redis-py and go-redis with SSDiskDB", to: "/blog/redis-py-and-go-redis-with-ssdiskdb/", text: "Keep your Redis library; what works and what doesn't" },
    { title: "SSDiskDB 0.5 for every language", to: "/blog/ssdiskdb-0-5-every-language/", text: "HTTP API, Redis sign-in, Python and Go clients" },
    { title: "Query SSDiskDB with curl", to: "/blog/query-ssdiskdb-with-curl/", text: "The HTTP API underneath the Go client" },
  ],
};

export default function Go(): ReactNode {
  return <LanguageLanding page={page} />;
}
