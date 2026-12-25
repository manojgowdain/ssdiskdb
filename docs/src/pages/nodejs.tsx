import type { ReactNode } from "react";
import LanguageLanding, { commonFeatures, type LanguagePage } from "@site/src/components/LanguageLanding";

const page: LanguagePage = {
  tab: "node",
  name: "Node.js",
  title: "SSDiskDB for Node.js: Client, Guides and Examples",
  description: "Use SSDiskDB from Node.js and TypeScript: npm install the 1.0 client, connect to a server over gRPC or HTTP, and open every guide, feature and API page in Node.js.",
  lead: <>Connect to an SSDiskDB server over gRPC, HTTP or HTTPS, with every data operation, TypeScript types and no native modules.</>,
  install: "npm install @manojgowdain/ssdiskdb",
  requirements: "Node.js 20.19+",
  codeLanguage: "js",
  quickStart: `import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app");

// Expires after 30 minutes
await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 });
console.log((await db.get("user:1")).name);

console.log(await db.incr("views"));
await db.close();`,
  output: "Asha\n1",
  limits: (
    <>
      <strong>1.0 is only a client.</strong> To open a database folder inside your process, or to get the 0.5 server
      from npm, install <code>@manojgowdain/ssdiskdb@0.5</code>. The <a href="/sdks/nodejs/#embedded">Node.js page</a>{" "}
      explains both.
    </>
  ),
  packageLinks: [
    { label: "npm: @manojgowdain/ssdiskdb", href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb" },
    { label: "JSR (Deno)", href: "https://jsr.io/@manojgowdain/ssdiskdb" },
    { label: "Node.js reference", href: "/sdks/nodejs/" },
  ],
  facts: [
    { term: "Package", value: "@manojgowdain/ssdiskdb" },
    { term: "Modes", value: "A server over gRPC (default), HTTP or HTTPS" },
    { term: "Needs", value: "Node.js 20.19 or newer; also Bun, Deno and browsers" },
    { term: "Extras", value: "Job queues, locks, rate limits, Pub/Sub, MULTI/EXEC" },
  ],
  start: [
    { title: "Getting started in Node.js", to: "/blog/getting-started-with-ssdiskdb/", text: "Install, store, expire and query in a few minutes" },
    { title: "Node.js reference", to: "/sdks/nodejs/", text: "Every method, option and type" },
    { title: "Install the server", to: "/guides/how-to-install-ssdiskdb/", text: "Install scripts, the background service, Docker" },
    { title: "Full reference", to: "/reference/", text: "Options, methods and the CLI on one page" },
  ],
  features: [
    ...commonFeatures,
    { title: "Publish and subscribe", to: "/features/publish-subscribe/", text: "Channels, patterns and request/reply" },
    { title: "In-memory cache", to: "/features/in-memory-cache/", text: "LRU or LFU in front of the disk" },
  ],
  guides: [
    { title: "Cache API responses", to: "/guides/how-to-use-ssdiskdb-as-cache/", text: "The cache-aside pattern" },
    { title: "Set expiry", to: "/guides/how-to-set-ttl-in-ssdiskdb/", text: "ttl, expire, persist and keepTtl" },
    { title: "Connect over gRPC", to: "/guides/how-to-connect-ssdiskdb-using-grpc/", text: "grpcTarget, TLS and server IDs" },
    { title: "Migrate from Redis", to: "/guides/migrate-from-redis/", text: "Keep your client, copy your data" },
    { title: "Run in the background", to: "/guides/run-in-background/", text: "systemd, launchd or Windows" },
    { title: "Back up to S3 or R2", to: "/guides/backup-to-s3/", text: "Schedules, encryption and restore" },
  ],
  redis: {
    library: "node-redis or ioredis",
    text: "Point node-redis or ioredis at SSDiskDB's Redis port with redis://my-app:<api-key>@localhost:6379: the same keys the native client sees. Lua scripts, and so BullMQ, are not supported.",
  },
  articles: [
    { title: "Express caching middleware", to: "/blog/express-caching-middleware/", text: "Persistent response caching for Express.js" },
    { title: "Fastify plugin and caching", to: "/blog/fastify-caching-plugin/", text: "Decorators, hooks and caching" },
    { title: "Session store", to: "/blog/nodejs-session-store/", text: "Persistent sessions for Node.js apps" },
    { title: "Rate limiting", to: "/blog/rate-limiting-nodejs/", text: "Persistent counters with expiry" },
    { title: "Job queue", to: "/blog/simple-job-queue-nodejs/", text: "A simple persistent queue with lists" },
    { title: "Leaderboard", to: "/blog/leaderboard-with-sorted-sets/", text: "Ranked scores with sorted sets" },
  ],
};

export default function NodeJs(): ReactNode {
  return <LanguageLanding page={page} />;
}
