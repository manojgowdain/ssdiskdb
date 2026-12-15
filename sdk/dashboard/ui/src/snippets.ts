// Copy-paste connection code for the Connect page and the Overview. Every sample is built
// from one Target: the real address of this server (its custom domain, HTTPS, ports) and,
// when the signed-in account may see it, the real server ID and API key.

export const KEY_PLACEHOLDER = "<api-key>";
export const SERVER_PLACEHOLDER = "<server-id>";

/** What GET /api/connection answers. */
export interface ConnectionInfo {
  listeners: {
    dashboard?: { port: number; host?: string; tls: boolean };
    grpc?: { port: number; tls: boolean };
    resp?: { port: number; host: string; tls: boolean; password: boolean };
  };
  settings: ConnectionSettings;
  canEdit: boolean;
  tls: {
    active: boolean;
    source: "dashboard" | "flags" | null;
    uploaded: CertificateSummary | null;
    coversDomain: boolean | null;
    restartNeeded: boolean;
  };
  applied?: "now" | "restart";
}

export interface ConnectionSettings {
  domain?: string;
  https: "server" | "proxy" | "none";
  publicPort?: number;
  redisHost?: string;
  redisPort?: number;
  grpcHost?: string;
}

export interface CertificateSummary {
  subject: string;
  issuer: string;
  names: string[];
  validFrom: string;
  validTo: string;
  expired: boolean;
  selfSigned: boolean;
}

export interface Target {
  serverId: string;
  apiKey: string;
  /** host:port, with the port always written: the clients default to 8971 without one. */
  hostPort: string;
  secure: boolean;
  /** Base URL of the HTTP API, e.g. https://db.example.com or http://localhost:8971. */
  httpBase: string;
  grpc?: { target: string; tls: boolean };
  /** Undefined while the Redis port is off. */
  redis?: { url: string; thisMachineOnly: boolean; tls: boolean };
}

type Place = Pick<Location, "host" | "hostname" | "protocol" | "port">;

const LOOPBACK = ["127.0.0.1", "::1", "localhost"];
const bracket = (host: string) => (host.includes(":") && !host.startsWith("[") ? `[${host}]` : host);
const isLocal = (host: string) => LOOPBACK.includes(host) || host.endsWith(".localhost");

/** The address apps use: the saved public address, else the one this page was opened on. */
export function buildTarget(place: Place, info?: ConnectionInfo | null, server?: { serverId?: string; apiKey?: string }): Target {
  const settings = info?.settings;
  const listeners = info?.listeners ?? {};
  const pageSecure = place.protocol === "https:";
  const domain = settings?.domain ?? place.hostname;
  const mode = settings?.https ?? (pageSecure ? "server" : "none");
  const secure = mode !== "none";
  const pagePort = Number(place.port) || (pageSecure ? 443 : 80);
  const port = settings?.publicPort ?? (mode === "proxy" ? 443 : settings?.domain ? listeners.dashboard?.port ?? pagePort : pagePort);
  const host = bracket(domain);
  const defaultPort = secure ? 443 : 80;
  const target: Target = {
    serverId: server?.serverId || SERVER_PLACEHOLDER,
    apiKey: server?.apiKey || KEY_PLACEHOLDER,
    hostPort: `${host}:${port}`,
    secure,
    httpBase: `${secure ? "https" : "http"}://${host}${port === defaultPort ? "" : `:${port}`}`
  };
  if (listeners.grpc) {
    target.grpc = { target: `${bracket(settings?.grpcHost ?? domain)}:${listeners.grpc.port}`, tls: listeners.grpc.tls };
  } else if (!info) {
    target.grpc = { target: `${host}:8972`, tls: pageSecure };
  }
  const resp = listeners.resp;
  if (resp) {
    const loopbackOnly = LOOPBACK.includes(resp.host);
    const redisHost = settings?.redisHost ?? (loopbackOnly || isLocal(domain) ? "localhost" : domain);
    const credentials = `${encodeURIComponent(target.serverId)}:${encodeURIComponent(target.apiKey)}`
      .replace(/%3C/g, "<").replace(/%3E/g, ">");
    target.redis = {
      url: `${resp.tls ? "rediss" : "redis"}://${credentials}@${bracket(redisHost)}:${settings?.redisPort ?? resp.port}`,
      thisMachineOnly: loopbackOnly && !settings?.redisHost,
      tls: resp.tls
    };
  } else if (!info) {
    target.redis = { url: `redis://${target.serverId}:${target.apiKey}@localhost:6379`, thisMachineOnly: true, tls: false };
  }
  return target;
}

/** ssdiskdb://<api-key>@host:port/<server-id>, the address every native client takes. */
export function ssdiskdbUrl(target: Target): string {
  return `${target.secure ? "ssdiskdb+https" : "ssdiskdb"}://${target.apiKey}@${target.hostPort}/${target.serverId}`;
}

/** The Redis URL, or the one the default Redis port would have, for code shown while it is off. */
export function redisUrlOf(target: Target): string {
  return target.redis?.url ?? `redis://${target.serverId}:${target.apiKey}@localhost:6379`;
}

export function envSnippet(target: Target): string {
  return `# Keep these out of your code: set them in your host's environment or a .env file
SSDISKDB_URL=${ssdiskdbUrl(target)}${target.redis ? `\nREDIS_URL=${target.redis.url}` : ""}`;
}

export function nodeSnippet(target: Target): string {
  return `// npm install @manojgowdain/ssdiskdb
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("${ssdiskdbUrl(target)}");

await db.set("user:1", { name: "Ada" }, { ttl: 3_600_000 }); // one hour
console.log(await db.get("user:1"));
await db.close();`;
}

const grpcSnippet = (target: Target, grpc: NonNullable<Target["grpc"]>) => `// npm install @manojgowdain/ssdiskdb
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  grpcTarget: "${grpc.target}",
  apiKey: "${target.apiKey}",
  serverId: "${target.serverId}"${grpc.tls ? ",\n  grpcTls: {}" : ""}
});

await db.set("user:1", { name: "Ada" });
console.log(await db.get("user:1"));
await db.close();`;

const embeddedSnippet = `// npm install @manojgowdain/ssdiskdb
import SSDiskDB from "@manojgowdain/ssdiskdb";

// Only one process can open a folder at a time.
const db = new SSDiskDB("./data/app");

await db.set("user:1", { name: "Ada" });
console.log(await db.get("user:1"));
await db.close();`;

const pythonSnippet = (target: Target) => `# pip install ssdiskdb
import ssdiskdb

with ssdiskdb.connect("${ssdiskdbUrl(target)}") as db:
    db.set("user:1", {"name": "Ada"}, ttl_ms=3_600_000)  # one hour
    print(db.get("user:1"))`;

const pythonAsyncSnippet = (target: Target) => `# pip install ssdiskdb
import asyncio
import ssdiskdb


async def main():
    async with await ssdiskdb.AsyncSSDiskDB.connect("${ssdiskdbUrl(target)}") as db:
        await db.set("user:1", {"name": "Ada"}, ttl_ms=3_600_000)
        print(await db.get("user:1"))

asyncio.run(main())`;

const goSnippet = (target: Target) => `// go get github.com/manojgowdain/ssdiskdb-go
package main

import (
	"context"
	"fmt"
	"log"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

func main() {
	ctx := context.Background()
	db, err := ssdiskdb.Connect(ctx, "${ssdiskdbUrl(target)}")
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	if _, err := db.Set(ctx, "user:1", map[string]string{"name": "Ada"}, ssdiskdb.TTL(time.Hour)); err != nil {
		log.Fatal(err)
	}
	user, err := db.Get(ctx, "user:1")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(user)
}`;

const httpSnippet = (target: Target) => {
  const auth = `-u '${target.serverId}:${target.apiKey}'`;
  return `curl ${auth} ${target.httpBase}/v1/kv/user:1 \\
  -X PUT -H 'Content-Type: application/json' -d '{"name":"Ada"}'

curl ${auth} ${target.httpBase}/v1/kv/user:1

# Any operation by name, with its arguments as a JSON array
curl ${auth} ${target.httpBase}/v1/incrby -d '["views", 5]'

# Every operation there is, as a list and as OpenAPI
curl ${target.httpBase}/v1
curl ${target.httpBase}/v1/openapi.json`;
};

const cliSnippet = (target: Target) => `npx ssdiskdb db call set '["user:1", "Ada"]' --uri '${ssdiskdbUrl(target)}'

npx ssdiskdb db call get '["user:1"]' --uri '${ssdiskdbUrl(target)}'`;

const redisCli = (url: string) => `redis-cli -u '${url}'${url.startsWith("rediss:") ? " --tls" : ""}
> SET user:1 Ada EX 3600
> GET user:1`;

const nodeRedis = (url: string) => `// npm install redis
import { createClient } from "redis";

const db = createClient({ url: "${url}" });
await db.connect();

await db.set("user:1", "Ada", { EX: 3600 });
console.log(await db.get("user:1"));
await db.quit();`;

const ioredis = (url: string) => `// npm install ioredis
import Redis from "ioredis";

const db = new Redis("${url}");

await db.set("user:1", "Ada", "EX", 3600);
console.log(await db.get("user:1"));
await db.quit();`;

const redisPy = (url: string) => `# pip install redis
import redis

db = redis.Redis.from_url("${url}", decode_responses=True)

db.set("user:1", "Ada", ex=3600)
print(db.get("user:1"))`;

const goRedis = (url: string) => `// go get github.com/redis/go-redis/v9
package main

import (
	"context"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

func main() {
	ctx := context.Background()
	options, err := redis.ParseURL("${url}")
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

function redisNote(target: Target): string {
  const signIn = `Keep the Redis library you already use. It signs in as ${target.serverId === SERVER_PLACEHOLDER ? "a server ID" : `"${target.serverId}"`} with its API key and sees the same keys as the other clients.`;
  if (!target.redis) {
    return `${signIn} The Redis port is off on this server: install SSDiskDB as a service (it opens 6379, or 6380 if that is taken), or start it with --resp-port 6379. The URL below is the one it will have.`;
  }
  if (target.redis.thisMachineOnly) {
    return `${signIn} The Redis port only accepts apps on this server's own machine. For apps elsewhere, start it with --resp-host 0.0.0.0 --resp-password <password> and TLS (--resp-key and --resp-cert), or reach it through an SSH tunnel.`;
  }
  return `${signIn} HTTPS proxies such as Cloudflare carry HTTP only: Redis connects to this port directly${target.redis.tls ? ", over TLS" : ""}.`;
}

export function snippetGroups(target: Target): SnippetGroup[] {
  const redis = redisUrlOf(target);
  return [
    {
      id: "node", label: "Node.js",
      note: "The native client has every feature. Connect to this server, or open a folder directly inside your own process.",
      snippets: [
        { title: "Connect to this server", code: nodeSnippet(target) },
        ...(target.grpc ? [{ title: "Connect over gRPC", code: grpcSnippet(target, target.grpc) }] : []),
        { title: "Run inside your app, no server", code: embeddedSnippet }
      ]
    },
    {
      id: "python", label: "Python", note: "Python 3.9 or newer. The client talks to this server over HTTP or HTTPS.",
      snippets: [{ title: "Python", code: pythonSnippet(target) }, { title: "Python with asyncio", code: pythonAsyncSnippet(target) }]
    },
    { id: "go", label: "Go", note: "Go 1.21 or newer; the client needs only the standard library.", snippets: [{ title: "Go", code: goSnippet(target) }] },
    {
      id: "redis", label: "Redis libraries", note: redisNote(target),
      snippets: [
        ...(target.redis ? [] : [{ title: "Open the Redis port", code: "ssdiskdb service install\n# or, in a terminal:\nnpx ssdiskdb start --resp-port 6379" }]),
        { title: "Redis URL", code: redis },
        { title: "redis-cli", code: redisCli(redis) },
        { title: "node-redis", code: nodeRedis(redis) },
        { title: "ioredis", code: ioredis(redis) },
        { title: "redis-py", code: redisPy(redis) },
        { title: "go-redis", code: goRedis(redis) }
      ]
    },
    {
      id: "http", label: "HTTP",
      note: "For any language, with nothing to install. Call it from a server, never from a web page: the API key gives full access to its namespace.",
      snippets: [{ title: "curl", code: httpSnippet(target) }]
    },
    { id: "cli", label: "Command line", note: "Any operation, from a terminal or a script. Arguments are a JSON array.", snippets: [{ title: "Command line", code: cliSnippet(target) }] },
    {
      id: "env", label: "Deployment",
      note: "Put the address in your host's environment (Docker, Kubernetes, Railway, Render, Vercel, systemd) and read it in code, so the API key never lands in Git.",
      snippets: [{ title: "Environment variables", code: envSnippet(target) }]
    }
  ];
}
