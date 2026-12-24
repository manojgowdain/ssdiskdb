import type { ReactNode } from "react";
import LanguageLanding, { commonFeatures, type LanguagePage } from "@site/src/components/LanguageLanding";

const page: LanguagePage = {
  tab: "node",
  tabLabel: "Node.js",
  name: "Bun",
  title: "SSDiskDB for Bun: Client, Redis and Examples",
  description: "Use SSDiskDB from Bun: bun add the npm package, connect to a server over HTTP or gRPC, or point Bun's built-in Redis client at it. Embedded mode needs Node.js.",
  lead: <>The npm package runs in Bun as it is: connect to an SSDiskDB server and use every data type from TypeScript with no build step. Bun's own <code>RedisClient</code> works too, through SSDiskDB's Redis port.</>,
  install: "bun add @manojgowdain/ssdiskdb@0.5",
  requirements: "Bun 1.1+",
  codeLanguage: "ts",
  quickStart: `import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8971/my-app");

// Expires after 30 minutes
await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 });
console.log((await db.get("user:1")).name);

console.log(await db.incr("views"));
await db.close();`,
  output: "Asha\n1",
  limits: (
    <>
      <strong>Embedded mode does not run in Bun.</strong> <code>new SSDiskDB("./data")</code> opens the database inside your
      process, and its settings store uses <code>better-sqlite3</code>, which Bun cannot load yet. Run the server with
      Node.js (the install script does this for you) and connect to it from Bun, as above.
    </>
  ),
  packageLinks: [
    { label: "npm: @manojgowdain/ssdiskdb", href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb" },
    { label: "Node.js reference (same API)", href: "/sdks/nodejs/" },
    { label: "Redis port", href: "/resp/" },
  ],
  facts: [
    { term: "Package", value: "@manojgowdain/ssdiskdb (npm)" },
    { term: "Works in Bun", value: "connect() over HTTP, HTTPS or gRPC" },
    { term: "Not in Bun", value: "Embedded mode; run the server with Node.js" },
    { term: "Tested with", value: "Bun 1.4 on Windows" },
  ],
  start: [
    { title: "Install the server", to: "/guides/how-to-install-ssdiskdb/", text: "One command; it runs in the background with Node.js" },
    { title: "Client reference", to: "/sdks/nodejs/", text: "The same API in Bun: every method, option and type" },
    { title: "Connect over gRPC", to: "/guides/how-to-connect-ssdiskdb-using-grpc/", text: "grpcTarget, TLS and server IDs" },
    { title: "Connect over HTTPS", to: "/guides/how-to-enable-tls/#client", text: "ssdiskdb+https:// URLs" },
  ],
  features: commonFeatures,
  guides: [
    { title: "Cache API responses", to: "/guides/how-to-use-ssdiskdb-as-cache/", text: "The cache-aside pattern" },
    { title: "Set expiry", to: "/guides/how-to-set-ttl-in-ssdiskdb/", text: "ttl, expire, persist and keepTtl" },
    { title: "Store JSON", to: "/guides/how-to-store-json/", text: "Objects in, objects out; read a path" },
    { title: "Use hashes", to: "/guides/how-to-use-hashes/", text: "hset, hincrby and hgetall" },
    { title: "Query with HTTP", to: "/guides/how-to-use-http-api/", text: "fetch() straight at the HTTP API" },
    { title: "Back up to S3 or R2", to: "/guides/backup-to-s3/", text: "Schedules, encryption and restore" },
  ],
  redis: {
    library: "Bun's RedisClient",
    text: "new RedisClient(\"redis://my-app:<api-key>@localhost:6379\") from \"bun\" connects to SSDiskDB's Redis port and sees the same keys as the native client; get and set were tested with Bun 1.4. node-redis and ioredis work as well. Lua scripts are not supported.",
  },
  articles: [
    { title: "Fastify plugin and caching", to: "/blog/fastify-caching-plugin/", text: "Decorators, hooks and caching" },
    { title: "Rate limiting", to: "/blog/rate-limiting-nodejs/", text: "Persistent counters with expiry" },
    { title: "Session store", to: "/blog/nodejs-session-store/", text: "Persistent sessions" },
    { title: "Query SSDiskDB with curl", to: "/blog/query-ssdiskdb-with-curl/", text: "The HTTP API under the client" },
  ],
};

export default function Bun(): ReactNode {
  return <LanguageLanding page={page} />;
}
