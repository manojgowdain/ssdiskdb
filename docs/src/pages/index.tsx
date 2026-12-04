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
  { title: "API and protocols", to: "/protocols/", text: "Compare the local API, HTTP RPC, gRPC, and limited RESP2." },
  { title: "Security", to: "/security/", text: "Review authentication, access control, TLS, and known gaps." },
  { title: "Developer tools", to: "/developer-tools/", text: "Use the CLI, browser dashboard, and Node.js package." },
  { title: "Use cases", to: "/use-cases/", text: "Assess embedded persistence and caching without unsupported compatibility claims." },
];

const traits: Array<{ title: string; text: string }> = [
  { title: "Disk-backed", text: "Values are stored in LevelDB and survive orderly process restarts. Capacity is bounded by the filesystem and storage-engine constraints." },
  { title: "Single-process ownership", text: "Only one process can open a given database directory for writing. Share access through a server transport rather than opening the same path from multiple app processes." },
  { title: "Explicit trade-offs", text: "Persistence and lower memory dependence do not imply Redis command parity, distributed availability, or in-memory Redis latency." },
];

const tiers: Array<{ title: string; text: string }> = [
  { title: "RAM for hot data", text: "An optional, bounded LRU cache keeps the most-read keys in memory. You choose its size; it is off by default." },
  { title: "SSD for the rest", text: "Everything else lives in LevelDB on the server's SSD or NVMe. It survives restarts and doesn't have to fit in RAM." },
  { title: "Your database stays the source of truth", text: "SSDiskDB caches what is expensive to load. It sits in front of your primary database rather than replacing it." },
];

const architecture = `Usual cache:   Application → Redis / RAM → Database
SSDiskDB:      Application → SSDiskDB → LRU cache (RAM) → LevelDB → SSD / NVMe`;

const quickStart = `import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data/ssdiskdb" });
try {
  await db.set("user:42", { name: "Ada", active: true });
  const user = await db.get("user:42");
  console.log(user);
  await db.del("user:42");
} finally {
  await db.close();
}`;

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
      title="LevelDB-backed Node.js database"
      description="Official SSDiskDB docs for a persistent LevelDB-backed Node.js key-value database. Explore APIs, TTL, HTTP RPC, gRPC, RESP2, security, deployment, and examples."
    >
      <header className={styles.hero} id="top">
        <div className="container">
          <p className={styles.eyebrow}>Persistent key-value storage for Node.js</p>
          <Heading as="h1" className={styles.title}>SSDiskDB: a disk-first database built on LevelDB</Heading>
          <p className={styles.summary}>
            SSDiskDB embeds a LevelDB-backed store in a Node.js process and adds JSON/binary values, expiration,
            batch and scan helpers, optional bounded caching, and network interfaces for selected use cases.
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
        <div className="alert alert--warning margin-bottom--lg" role="note">
          <strong>Compatibility note:</strong> SSDiskDB is not a drop-in Redis replacement. The RESP2 listener and
          Redis-inspired APIs cover a limited subset; behavior, data model, and transport support differ. Review the{" "}
          <Link to="/reference/#compatibility">compatibility matrix</Link> before migrating.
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
            SSDiskDB isn't meant to replace Redis or your primary database. It's another option when you want
            persistent, disk-backed caching and storage without fitting the whole data set in RAM. See the{" "}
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
            SSDiskDB is an embedded database library, not a standalone database daemon by default. A local application
            opens one database directory and uses the promise-based TypeScript/JavaScript client. The project also offers
            a dashboard server, an SSDiskDB-specific HTTP RPC interface, gRPC, and an optional limited RESP2 listener.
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
            It is not a managed cloud database, a multi-node database cluster, a Redis persistence-file reader, or a
            general-purpose SQL engine.
          </p>
        </section>

        <section id="quick-start" className={styles.section}>
          <Heading as="h2">Quick start</Heading>
          <p>Install the scoped npm package, open a local database directory, then close the client when finished:</p>
          <CodeBlock language="bash">npm install @manojgowdain/ssdiskdb</CodeBlock>
          <CodeBlock language="js">{quickStart}</CodeBlock>
          <p>
            <code>connect()</code> with no arguments uses <code>./ssdb-local-db</code>. JSON-compatible values and
            Node.js <code>Buffer</code>s are supported by the client.
          </p>
        </section>
      </main>
    </Layout>
  );
}
