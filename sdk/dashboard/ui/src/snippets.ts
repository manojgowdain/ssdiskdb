// Copy-paste connection code for the Connect page and the Overview. Keys are always placeholders.

const KEY = "<api-key>";
const SERVER = "<server-id>";
export const redisUrl = `redis://${SERVER}:${KEY}@localhost:6379`;

type Place = Pick<Location, "host" | "hostname" | "protocol">;

const isTls = (place: Place) => place.protocol === "https:";
const origin = (place: Place) => `${place.protocol}//${place.host}`;

const address = (place: Place) => `${isTls(place) ? "ssdiskdb+https" : "ssdiskdb"}://${KEY}@${place.host}/${SERVER}`;

export function nodeSnippet(place: Place): string {
  return `// npm install @manojgowdain/ssdiskdb
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("${address(place)}");

await db.set("user:1", { name: "Ada" }, { ttl: 3_600_000 }); // one hour
console.log(await db.get("user:1"));
await db.close();`;
}

const grpcSnippet = (place: Place) => `// npm install @manojgowdain/ssdiskdb
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  grpcTarget: "${place.hostname}:8972", // the server's --grpc-port
  apiKey: "${KEY}",
  serverId: "${SERVER}"${isTls(place) ? ",\n  grpcTls: {}" : ""}
});

await db.set("user:1", { name: "Ada" });
console.log(await db.get("user:1"));
await db.close();`;

const httpSnippet = (place: Place) => `curl -u ${SERVER}:${KEY} ${origin(place)}/v1/kv/user:1 \\
  -X PUT -H 'Content-Type: application/json' -d '{"name":"Ada"}'

curl -u ${SERVER}:${KEY} ${origin(place)}/v1/kv/user:1

# Any operation by name, with its arguments as a JSON array
curl -u ${SERVER}:${KEY} ${origin(place)}/v1/incrby -d '["views", 5]'

# Every operation there is, as a list and as OpenAPI
curl ${origin(place)}/v1
curl ${origin(place)}/v1/openapi.json`;

const embeddedSnippet = `// npm install @manojgowdain/ssdiskdb
import SSDiskDB from "@manojgowdain/ssdiskdb";

// Only one process can open a folder at a time.
const db = new SSDiskDB("./data/app");

await db.set("user:1", { name: "Ada" });
console.log(await db.get("user:1"));
await db.close();`;

const pythonSnippet = (place: Place) => `# pip install ssdiskdb
from ssdiskdb import SSDiskDB

db = SSDiskDB.from_url("${address(place)}")

db.set("user:1", {"name": "Ada"})
print(db.get("user:1"))`;

const goSnippet = (place: Place) => `// go get github.com/manojgowdain/ssdiskdb/go-sdk
package main

import (
	"context"
	"fmt"
	"log"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb/go-sdk"
)

func main() {
	ctx := context.Background()
	db, err := ssdiskdb.Connect(ctx, "${address(place)}")
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	if _, err := db.Set(ctx, "user:1", map[string]string{"name": "Ada"}, ssdiskdb.TTL(time.Hour)); err != nil {
		log.Fatal(err)
	}
	user, err := db.Get(ctx, "user:1")
	fmt.Println(user, err)
}`;

const cliSnippet = (place: Place) => `npx ssdiskdb db call set '["user:1", "Ada"]' \\
  --remote ${origin(place)} --apiKey ${KEY} --serverId ${SERVER}

npx ssdiskdb db call get '["user:1"]' \\
  --remote ${origin(place)} --apiKey ${KEY} --serverId ${SERVER}`;

const nodeRedis = `// npm install redis
import { createClient } from "redis";

const db = createClient({ url: "${redisUrl}" });
await db.connect();

await db.set("user:1", "Ada", { EX: 3600 });
console.log(await db.get("user:1"));
await db.quit();`;

const ioredis = `// npm install ioredis
import Redis from "ioredis";

const db = new Redis("${redisUrl}");

await db.set("user:1", "Ada", "EX", 3600);
console.log(await db.get("user:1"));
await db.quit();`;

const redisPy = `# pip install redis
import redis

db = redis.Redis.from_url("${redisUrl}", decode_responses=True)

db.set("user:1", "Ada", ex=3600)
print(db.get("user:1"))`;

const goRedis = `// go get github.com/redis/go-redis/v9
package main

import (
	"context"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

func main() {
	ctx := context.Background()
	options, err := redis.ParseURL("${redisUrl}")
	if err != nil {
		panic(err)
	}
	db := redis.NewClient(options)
	defer db.Close()

	if err := db.Set(ctx, "user:1", "Ada", time.Hour).Err(); err != nil {
		panic(err)
	}
	fmt.Println(db.Get(ctx, "user:1").Val())
}`;

export interface SnippetGroup { id: string; label: string; note: string; snippets: Array<{ title: string; code: string }> }

export function snippetGroups(place: Place): SnippetGroup[] {
  return [
    {
      id: "node", label: "Node.js",
      note: "The native client has every feature. Connect to this server, or open a folder directly inside your own process.",
      snippets: [{ title: "Connect to this server", code: nodeSnippet(place) }, { title: "Connect over gRPC", code: grpcSnippet(place) }, { title: "Run inside your app, no server", code: embeddedSnippet }]
    },
    { id: "python", label: "Python", note: "The client talks to this server over HTTP.", snippets: [{ title: "Python", code: pythonSnippet(place) }] },
    { id: "go", label: "Go", note: "The client needs only the standard library. go-redis works too: see the Redis tab.", snippets: [{ title: "Go", code: goSnippet(place) }] },
    { id: "http", label: "HTTP", note: "For any language, with nothing to install. Run curl from a server, not from a web page: the API key gives full access to its namespace.", snippets: [{ title: "curl", code: httpSnippet(place) }] },
    {
      id: "redis", label: "Redis libraries",
      note: "Keep the Redis library you already use. Sign in with a server ID and its API key to see the same keys as the other clients here. The Redis port is open if SSDiskDB runs as a service; otherwise start the server with --resp-port. It listens only on the server's own machine unless you set --resp-host, which also needs a password and TLS.",
      snippets: [
        { title: "Open the Redis port", code: "npx ssdiskdb start --resp-port 6379" },
        { title: "node-redis", code: nodeRedis },
        { title: "ioredis", code: ioredis },
        { title: "redis-py", code: redisPy },
        { title: "go-redis", code: goRedis }
      ]
    },
    { id: "cli", label: "Command line", note: "Any operation, from a terminal or a script. Arguments are a JSON array.", snippets: [{ title: "Command line", code: cliSnippet(place) }] }
  ];
}
