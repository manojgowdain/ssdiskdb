import type { ReactNode } from "react";
import LanguageLanding, { commonFeatures, type LanguagePage } from "@site/src/components/LanguageLanding";

const page: LanguagePage = {
  tab: "node",
  tabLabel: "Node.js",
  name: "Deno",
  title: "SSDiskDB for Deno: JSR Package and Examples",
  description: "Use SSDiskDB from Deno: deno add the JSR package, connect to a server over HTTP or gRPC with network and environment permissions, and use every data type.",
  lead: <>The package is published on JSR with its TypeScript source, so Deno type-checks it directly. Connect to an SSDiskDB server and use every data type; the code on the Node.js tabs runs unchanged.</>,
  install: "deno add jsr:@manojgowdain/ssdiskdb@0.5",
  requirements: "Deno 2",
  codeLanguage: "ts",
  quickStart: `// main.ts — run with: deno run --allow-net --allow-env main.ts
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8971/my-app");

// Expires after 30 minutes
await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 });
console.log((await db.get("user:1")).name);

console.log(await db.incr("views"));
await db.close();`,
  output: "Asha\n1",
  limits: (
    <>
      <strong>Use Deno as a client.</strong> Embedded mode, <code>new SSDiskDB("./data")</code>, needs the native
      LevelDB and SQLite modules from npm. Run the server with Node.js (the install script does this for you) and
      connect to it from Deno, as above.
      <br />
      <strong>gRPC needs SSDiskDB 0.5.1 or newer and a recent Deno.</strong> In 0.5.0 the gRPC client could not
      find its schema under JSR; HTTP (<code>ssdiskdb://</code>) works with every Deno 2. Deno 2.4 lacks
      <code>http2.getDefaultSettings</code>, which the gRPC library calls; CI tests gRPC on the latest Deno 2.
      <br />
      <strong>Inside a folder with a package.json</strong>, Deno looks for npm packages in <code>node_modules</code>
      and stops with "Could not find a matching package". Add a <code>deno.json</code> with{" "}
      <code>{'{ "nodeModulesDir": "none" }'}</code>, or run with <code>--node-modules-dir=none</code>.
    </>
  ),
  packageLinks: [
    { label: "JSR: @manojgowdain/ssdiskdb", href: "https://jsr.io/@manojgowdain/ssdiskdb" },
    { label: "Client reference (same API)", href: "/sdks/nodejs/" },
    { label: "Install guide: Deno", href: "/guides/how-to-install-ssdiskdb/#deno" },
  ],
  facts: [
    { term: "Package", value: "jsr:@manojgowdain/ssdiskdb@0.5" },
    { term: "Needs", value: "Deno 2" },
    { term: "Permissions", value: "--allow-net, and --allow-env for the gRPC library's settings" },
    { term: "Talks to", value: "An SSDiskDB server over HTTP, HTTPS or gRPC" },
  ],
  start: [
    { title: "Install the server", to: "/guides/how-to-install-ssdiskdb/", text: "One command; it runs in the background with Node.js" },
    { title: "Client reference", to: "/sdks/nodejs/", text: "The same API in Deno: every method, option and type" },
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
    library: "a Redis client",
    text: "npm:redis (node-redis) connects to SSDiskDB's Redis port with redis://my-app:<api-key>@localhost:6379 and sees the same keys as the native client. Lua scripts are not supported.",
  },
  articles: [
    { title: "SSDiskDB 0.5 for every language", to: "/blog/ssdiskdb-0-5-every-language/", text: "HTTP API, Redis sign-in and new clients" },
    { title: "Query SSDiskDB with curl", to: "/blog/query-ssdiskdb-with-curl/", text: "The HTTP API under the client" },
    { title: "Rate limiting", to: "/blog/rate-limiting-nodejs/", text: "Persistent counters with expiry" },
    { title: "Session store", to: "/blog/nodejs-session-store/", text: "Persistent sessions" },
  ],
};

export default function Deno(): ReactNode {
  return <LanguageLanding page={page} />;
}
