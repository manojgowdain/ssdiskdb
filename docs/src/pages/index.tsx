import { useEffect, type ReactNode } from "react";
import Link from "@docusaurus/Link";
import Layout from "@theme/Layout";
import CodeBlock from "@theme/CodeBlock";
import Heading from "@theme/Heading";
import styles from "./index.module.css";

// The old single-page site linked to /#<section>. Those sections now live on
// /reference/; send old links there instead of leaving readers at the top.
const movedSections = new Set([
  "installation", "connection-options", "configuration", "methods", "strings", "collections",
  "advanced-types", "ttl", "transactions", "http-api", "security", "cli", "dashboard", "storage",
  "deployment", "troubleshooting", "compatibility", "sdk-support", "references",
]);

const directory: Array<{ title: string; to: string; text: string }> = [
  { title: "Features", to: "/features/", text: "LevelDB storage, TTL, cache, data structures, and local Pub/Sub." },
  { title: "Guides", to: "/guides/", text: "Install, set TTL, use Pub/Sub, connect over gRPC, and configure TLS." },
  { title: "API and protocols", to: "/protocols/", text: "The native API, gRPC, HTTP RPC, and Redis-compatible RESP2." },
  { title: "Migrate from Redis", to: "/guides/migrate-from-redis/", text: "Keep your Redis client, check command support, copy and verify data with TTLs." },
  { title: "Operations", to: "/architecture/storage-durability/", text: "Durability, backups, health and integrity checks, metrics and limitations." },
  { title: "Security", to: "/security/", text: "Review authentication, access control, TLS, and known gaps." },
  { title: "Developer tools", to: "/developer-tools/", text: "Use the CLI, browser dashboard, and Node.js package." },
  { title: "Use cases", to: "/use-cases/", text: "Caching, persistent storage, and moving workloads from Redis." },
  { title: "Blog", to: "/blog/", text: "Tested tutorials: caching, TTLs, queues, rate limits, sessions, backups and production setup." },
  { title: "Redis alternative", to: "/redis-alternative/", text: "How a disk-based store compares with Redis, honestly, and when each one fits." },
];

const traits: Array<{ title: string; text: string }> = [
  { title: "Disk-backed", text: "Values are stored in LevelDB and survive orderly process restarts. Capacity is bounded by the filesystem and storage-engine constraints." },
  { title: "Single-process ownership", text: "Only one process can open a given database directory for writing. Share access through a server transport rather than opening the same path from multiple app processes." },
  { title: "Explicit trade-offs", text: "Single node today, a subset of Redis commands, and SSD latency for keys that are not cached. Every limitation is documented." },
];

const tiers: Array<{ title: string; text: string }> = [
  { title: "RAM for hot data", text: "An optional cache keeps the most-read keys in memory: LRU or LFU, bounded by entries and bytes, with negative caching and warm-up." },
  { title: "SSD for the rest", text: "Everything else lives in LevelDB on the server's SSD or NVMe. It survives restarts and doesn't have to fit in RAM." },
  { title: "Your database stays the source of truth", text: "SSDiskDB caches what is expensive to load. It sits in front of your primary database rather than replacing it." },
];

const architecture = `Usual cache:   Application → Redis / RAM → Database
SSDiskDB:      Application → SSDiskDB → cache (RAM, optional) → LevelDB → SSD / NVMe`;

const quickStart = `import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data/ssdiskdb");
try {
  await db.set("user:1", "Manoj");
  console.log(await db.get("user:1")); // "Manoj"
  await db.set("session:9", { userId: 1 }, { ttl: 60_000 });
} finally {
  await db.close();
}`;

const redisStart = `import { createClient } from "redis";

// npx ssdiskdb start --resp-port 6380
const client = createClient({ url: "redis://localhost:6380", RESP: 2 });
await client.connect();
await client.set("user:1", "Manoj");
console.log(await client.get("user:1"));`;

function Card({ title, to, children }: { title: string; to?: string; children: ReactNode }) {
  return (
    <article className={styles.card}>
      <Heading as="h3">{to ? <Link to={to}>{title}</Link> : title}</Heading>
      <p>{children}</p>
    </article>
  );
}

export default function Home(): ReactNode {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (movedSections.has(id)) window.location.replace(`/reference/#${id}`);
  }, []);

  return (
    <Layout
      title="Persistent Storage. Intelligent Caching."
      description="SSDiskDB is an open-source, disk-first key-value database for Node.js on LevelDB: persistent storage, intelligent caching and Redis-compatible connectivity."
    >
      <header className={styles.hero} id="top">
        <div className="container">
          <p className={styles.eyebrow}>Persistent Storage. Intelligent Caching.</p>
          <Heading as="h1" className={styles.title}>SSDiskDB: a disk-first key-value database</Heading>
          <p className={styles.summary}>
            SSDiskDB is a disk-first key-value database built on LevelDB, offering persistent storage, intelligent
            caching, multiple data structures and Redis-compatible connectivity.
          </p>
          <div className={styles.actions}>
            <Link className="button button--primary button--lg" to="/guides/how-to-install-ssdiskdb/">Get started</Link>
            <Link className="button button--secondary button--lg" to="/reference/">Read the reference</Link>
          </div>
          <ul className={styles.pills}>
            <li><Link to="/ai/">For AI agents: ssdiskdb.js.org/ai</Link></li>
            <li><a href="https://www.npmjs.com/package/@manojgowdain/ssdiskdb">npm: @manojgowdain/ssdiskdb</a></li>
            <li><a href="https://jsr.io/@manojgowdain/ssdiskdb">JSR package</a></li>
            <li><a href="https://github.com/manojgowdain/ssdiskdb">Source and issues</a></li>
            <li><a href="https://github.com/manojgowdain/ssdiskdb/blob/main/LICENSE">Apache-2.0</a></li>
          </ul>
        </div>
      </header>

      <main className="container margin-vert--lg">
        <div className="alert alert--info margin-bottom--lg" role="note">
          <strong>Coming from Redis?</strong> Point your existing Redis client at SSDiskDB's RESP2 listener and copy
          your data with <code>npx ssdiskdb migrate redis</code>. SSDiskDB implements a{" "}
          <Link to="/resp/">subset of Redis commands</Link>; check yours with{" "}
          <code>npx ssdiskdb migrate commands</code> and read the <Link to="/guides/migrate-from-redis/">migration guide</Link>.
        </div>

        <section id="why" className={styles.section}>
          <Heading as="h2">What if your server's SSD could become your cache?</Heading>
          <p>
            A cache saves you from making the same expensive database call again and again. The usual place for it is
            RAM, through Redis or a similar store. RAM is extremely fast, but it gets expensive as the cached data grows.
            SSDiskDB asks which data actually needs RAM, and which can live on fast persistent storage.
          </p>
          <CodeBlock language="text">{architecture}</CodeBlock>
          <div className={styles.grid}>
            {tiers.map((tier) => <Card key={tier.title} title={tier.title}>{tier.text}</Card>)}
          </div>
          <p>
            SSDiskDB is its own database: use it as persistent storage, as a cache in front of your primary
            database, or as the home for data that has outgrown RAM. See the{" "}
            <Link to="/use-cases/caching/">caching guide</Link> for the cache-aside pattern, or give your AI coding
            agent the <Link to="/ai/">integration guide for AI agents</Link>. The idea behind SSDiskDB is in the blog
            post <a href="https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching">SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe</a> by{" "}
            <a href="https://manojgowda.in/">Manoj Gowda</a>.
          </p>
        </section>

        <section id="documentation-directory" className={styles.section}>
          <Heading as="h2">Explore SSDiskDB documentation</Heading>
          <p>
            Search across feature pages, practical guides, API and protocol references, and troubleshooting notes.
            Each page describes the implemented surface and its limitations.
          </p>
          <div className={styles.grid}>
            {directory.map((entry) => <Card key={entry.to} title={entry.title} to={entry.to}>{entry.text}</Card>)}
          </div>
        </section>

        <section id="introduction" className={styles.section}>
          <Heading as="h2">Introduction</Heading>
          <p>
            Use SSDiskDB embedded in a Node.js process with the native API (recommended), or run it as a server
            reached over gRPC, HTTP RPC or the Redis protocol, managed from a dashboard and CLI. It adds atomic
            batches, consistent encrypted backups, health and integrity checks, and Prometheus metrics.
          </p>
          <div className={styles.grid}>
            {traits.map((trait) => <Card key={trait.title} title={trait.title}>{trait.text}</Card>)}
          </div>
          <Heading as="h3" id="motivation">What it is suited for</Heading>
          <p>
            Use SSDiskDB when a Node.js service needs embedded persistent key-value storage, optional TTLs, scans, or a
            small local store without operating a separate database process. Evaluate write amplification, disk
            capacity, and operational recovery for your own workload before production use.
          </p>
          <p>
            It is not (yet) a multi-node cluster, not a managed cloud service, and not a SQL engine. See the{" "}
            <Link to="/architecture/limitations/">limitations</Link>.
          </p>
        </section>

        <section id="quick-start" className={styles.section}>
          <Heading as="h2">Quick start</Heading>
          <Heading as="h3">Native API (recommended)</Heading>
          <CodeBlock language="bash">npm install @manojgowdain/ssdiskdb</CodeBlock>
          <CodeBlock language="js">{quickStart}</CodeBlock>
          <p>
            <code>new SSDiskDB()</code> with no arguments uses <code>./ssdb-local-db</code>; <code>connect()</code> from
            earlier versions works the same way. Values can be any JSON value or a <code>Buffer</code>.
          </p>
          <Heading as="h3">Redis-compatible API</Heading>
          <CodeBlock language="js">{redisStart}</CodeBlock>
          <p>Data written either way is visible to the other.</p>
        </section>
      </main>
    </Layout>
  );
}
