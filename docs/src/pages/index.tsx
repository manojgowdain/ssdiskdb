import { useEffect, type ReactNode } from "react";
import Link from "@docusaurus/Link";
import Layout from "@theme/Layout";
import CodeBlock from "@theme/CodeBlock";
import Heading from "@theme/Heading";
import Tabs from "@theme/Tabs";
import TabItem from "@theme/TabItem";
import styles from "./index.module.css";

// The old single-page site linked to /#<section>. Those sections now live on
// /reference/; send old links there instead of leaving readers at the top.
const movedSections = new Set([
  "installation", "connection-options", "configuration", "methods", "strings", "collections",
  "advanced-types", "ttl", "transactions", "http-api", "security", "cli", "dashboard", "storage",
  "deployment", "troubleshooting", "compatibility", "sdk-support", "references",
]);

const languages: Array<{ title: string; to: string; install: string; text: string }> = [
  { title: "Node.js", to: "/nodejs/", install: "npm install @manojgowdain/ssdiskdb", text: "JavaScript and TypeScript, embedded in your process or connected to a server. Every feature." },
  { title: "Python", to: "/python/", install: "pip install ssdiskdb", text: "Synchronous and asyncio clients with type hints. Python 3.9+." },
  { title: "Go", to: "/go/", install: "go get github.com/manojgowdain/ssdiskdb-go", text: "Context on every call, typed values, standard library only. Go 1.21+." },
  { title: "Any language", to: "/rest-api/", install: "curl -u my-app:<api-key> localhost:8971/v1/get/user:1", text: "Plain HTTP: one URL per operation, with an OpenAPI description to generate a client." },
  { title: "Redis libraries", to: "/resp/", install: "redis://my-app:<api-key>@localhost:6379", text: "Java, .NET, Rust, PHP, Ruby: keep the Redis client you already use." },
];

const directory: Array<{ title: string; to: string; text: string }> = [
  { title: "API reference", to: "/api/", text: "All 94 operations with real answers in Node.js, Python, Go, Redis, HTTP, gRPC and the CLI." },
  { title: "Features", to: "/features/", text: "Storage, expiry, the cache, every data structure, transactions and Pub/Sub." },
  { title: "Guides", to: "/guides/", text: "Install, run in the background, cache, set expiry, back up to S3 and enable TLS." },
  { title: "Protocols", to: "/protocols/", text: "HTTP and HTTPS, gRPC, and the Redis protocol (RESP2 and RESP3)." },
  { title: "Migrate from Redis", to: "/guides/migrate-from-redis/", text: "Keep your Redis client, check command support, copy and verify data with TTLs." },
  { title: "Operations", to: "/architecture/storage-durability/", text: "Durability, backups, health and integrity checks, metrics and limitations." },
  { title: "Security", to: "/security/", text: "Review authentication, access control, TLS, and known gaps." },
  { title: "Developer tools", to: "/developer-tools/", text: "The dashboard, the CLI and the client libraries." },
  { title: "Use cases", to: "/use-cases/", text: "Caching, persistent storage, and moving workloads from Redis." },
  { title: "Blog", to: "/blog/", text: "Tested tutorials: caching, TTLs, queues, rate limits, sessions, backups and production setup." },
  { title: "Redis alternative", to: "/redis-alternative/", text: "How a disk-based store compares with Redis, honestly, and when each one fits." },
];

const traits: Array<{ title: string; text: string }> = [
  { title: "Disk-backed", text: "Values are stored in LevelDB and survive orderly process restarts. Capacity is bounded by the filesystem and storage-engine constraints." },
  { title: "One server, every language", text: "Run it as a server and reach the same keys from Node.js, Python, Go, curl or any Redis library, each app in its own namespace." },
  { title: "Explicit trade-offs", text: "Single node today, no Lua scripts, and SSD latency for keys that are not cached. Every limitation is documented." },
];

const tiers: Array<{ title: string; text: string }> = [
  { title: "RAM for hot data", text: "An optional cache keeps the most-read keys in memory: LRU or LFU, bounded by entries and bytes, with negative caching and warm-up." },
  { title: "SSD for the rest", text: "Everything else lives in LevelDB on the server's SSD or NVMe. It survives restarts and doesn't have to fit in RAM." },
  { title: "Your database stays the source of truth", text: "SSDiskDB caches what is expensive to load. It sits in front of your primary database rather than replacing it." },
];

const architecture = `Usual cache:   Application → Redis / RAM → Database
SSDiskDB:      Application → SSDiskDB → cache (RAM, optional) → LevelDB → SSD / NVMe`;

const requestFlow = `API request
  → SSDiskDB: cache hit? → yes → return the data
  → no → load from the primary database
  → store it in SSDiskDB
  → return the data`;

const quickStarts: Array<{ value: string; label: string; language: string; install: string; code: string }> = [
  {
    value: "node", label: "Node.js", language: "js", install: "npm install @manojgowdain/ssdiskdb",
    code: `import SSDiskDB from "@manojgowdain/ssdiskdb";

// Embedded: the database lives in ./data/ssdiskdb, inside your process.
// To use a server instead: await SSDiskDB.connect("ssdiskdb://<api-key>@localhost:8971/my-app")
const db = new SSDiskDB("./data/ssdiskdb");
await db.set("user:1", { name: "Asha" });
console.log(await db.get("user:1"));                    // { name: 'Asha' }
await db.set("session:9", { userId: 1 }, { ttl: 60_000 }); // expires in 60 s
await db.close();`,
  },
  {
    value: "python", label: "Python", language: "python", install: "pip install ssdiskdb",
    code: `import ssdiskdb

with ssdiskdb.connect("ssdiskdb://<api-key>@localhost:8971/my-app") as db:
    db.set("user:1", {"name": "Asha"})
    print(db.get("user:1"))                              # {'name': 'Asha'}
    db.set("session:9", {"userId": 1}, ttl_ms=60_000)    # expires in 60 s`,
  },
  {
    value: "go", label: "Go", language: "go", install: "go get github.com/manojgowdain/ssdiskdb-go",
    code: `db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8971/my-app")
if err != nil {
	return err
}
defer db.Close()

if _, err := db.Set(ctx, "user:1", User{Name: "Asha"}); err != nil {
	return err
}
user, err := ssdiskdb.GetAs[User](ctx, db, "user:1")    // User{Name: "Asha"}
_, err = db.Set(ctx, "session:9", map[string]any{"userId": 1}, ssdiskdb.TTL(time.Minute))`,
  },
  {
    value: "redis", label: "Redis", language: "js", install: "npm install redis   # or redis-py, go-redis, Jedis, Lettuce…",
    code: `import { createClient } from "redis";

// my-app is your server ID; the dashboard's Connect page shows your exact URL.
// The Redis port is open when SSDiskDB runs as a service (ssdiskdb service install);
// with "ssdiskdb start" in a terminal, add --resp-port 6379.
const client = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
await client.connect();
await client.set("user:1", JSON.stringify({ name: "Asha" }));
console.log(await client.get("user:1"));                 // {"name":"Asha"}
await client.quit();`,
  },
  {
    value: "http", label: "HTTP", language: "bash", install: "# nothing to install",
    code: `curl -u my-app:<api-key> http://localhost:8971/v1/set -d '["user:1", {"name": "Asha"}]'
curl -u my-app:<api-key> http://localhost:8971/v1/get/user:1
# {"result":{"name":"Asha"}}`,
  },
];

function Card({ title, to, children, footer, className }: { title: string; to?: string; children: ReactNode; footer?: ReactNode; className?: string }) {
  return (
    <article className={className ? `${styles.card} ${className}` : styles.card}>
      <Heading as="h3">{to ? <Link to={to}>{title}</Link> : title}</Heading>
      <p>{children}</p>
      {footer}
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
      description="SSDiskDB is an open-source, disk-first key-value database on LevelDB for Node.js, Python, Go and any Redis client: persistent storage and smart caching."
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
            <li><a href="https://pypi.org/project/ssdiskdb/">PyPI: ssdiskdb</a></li>
            <li><a href="https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go">Go: ssdiskdb-go</a></li>
            <li><a href="https://jsr.io/@manojgowdain/ssdiskdb">JSR package</a></li>
            <li><a href="https://github.com/manojgowdain/ssdiskdb">Source and issues</a></li>
            <li><a href="https://github.com/manojgowdain/ssdiskdb/blob/main/LICENSE">Apache-2.0</a></li>
          </ul>
        </div>
      </header>

      <main className="container margin-vert--lg">
        <section id="languages" className={styles.section}>
          <Heading as="h2">Choose your language</Heading>
          <p>
            Pick yours on any code tab and every page of these docs follows: the API reference, the features and the guides.
          </p>
          <div className={`${styles.grid} ${styles.languageGrid}`}>
            {languages.map((language) => (
              <Card
                key={language.title}
                title={language.title}
                to={language.to}
                className={styles.languageCard}
                footer={<code className={styles.install}>{language.install}</code>}
              >
                {language.text}
              </Card>
            ))}
          </div>
        </section>

        <div className="alert alert--info margin-bottom--lg" role="note">
          <strong>Coming from Redis?</strong> Point your Redis client at SSDiskDB (RESP2 and RESP3) and copy your data
          with <code>npx ssdiskdb migrate redis</code>. Most commands work, including <code>WATCH</code>/<code>MULTI</code>,
          Pub/Sub and blocking pops; Lua scripts do not. Check yours with <code>npx ssdiskdb migrate commands</code> and
          read the <Link to="/guides/migrate-from-redis/">migration guide</Link>.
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
            <Link to="/developer/">Manoj Gowda</Link>.
          </p>
        </section>

        <section id="developer-note" className={styles.section}>
          <Heading as="h2">Developer note: why I built SSDiskDB</Heading>
          <div className={styles.note}>
            <p>
              When we talk about caching, the idea is simple: instead of making the same database call again and again,
              we keep frequently reused data somewhere faster and read it from there. The usual answer is
              Application → Redis/RAM → Database. RAM is extremely fast, but it becomes expensive as the cached data grows.
            </p>
            <p>
              So I started exploring a different approach: what if the server&apos;s SSD or NVMe storage became a
              persistent caching layer? That idea led to SSDiskDB, a disk-backed key-value database built on LevelDB.
              Instead of keeping the whole cache in RAM, it uses the server&apos;s storage and keeps an internal cache for
              the data that is read most often:
            </p>
            <ul>
              <li><strong>RAM</strong> for hot data.</li>
              <li><strong>SSD</strong> for larger reusable data.</li>
              <li><strong>Your primary database</strong> as the source of truth.</li>
            </ul>
            <CodeBlock language="text">{requestFlow}</CodeBlock>
            <p>
              The goal isn&apos;t to replace Redis or your primary database. It&apos;s another option for when you want
              persistent, disk-backed caching and storage without the whole data set having to fit in RAM.
            </p>
            <p>
              The project started from a simple question: <em>why should caching always mean RAM?</em> Maybe the better
              question is: <em>which data actually needs RAM, and which data can live efficiently on fast persistent
              storage?</em> That&apos;s the idea I&apos;m exploring with SSDiskDB.
            </p>
            <p className={styles.signature}>
              — <Link to="/developer/">Manoj Gowda</Link>, creator of SSDiskDB
            </p>
          </div>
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
            Run SSDiskDB as a server, in the background with one command, and reach it from Node.js, Python, Go, any
            Redis library or plain HTTP; or embed it in a Node.js process. A dashboard and CLI manage keys, expiry,
            storage and backups. It adds atomic batches, consistent encrypted backups to S3 or R2, health and
            integrity checks, and Prometheus metrics.
          </p>
          <div className={styles.grid}>
            {traits.map((trait) => <Card key={trait.title} title={trait.title}>{trait.text}</Card>)}
          </div>
          <Heading as="h3" id="motivation">What it is suited for</Heading>
          <p>
            Use SSDiskDB when your services need persistent key-value storage or a cache that outgrows RAM, with
            expiry on every type, scans and leaderboards, shared by applications in different languages. Evaluate write amplification, disk
            capacity, and operational recovery for your own workload before production use.
          </p>
          <p>
            It is not (yet) a multi-node cluster, not a managed cloud service, and not a SQL engine. See the{" "}
            <Link to="/architecture/limitations/">limitations</Link>.
          </p>
        </section>

        <section id="quick-start" className={styles.section}>
          <Heading as="h2">Quick start</Heading>
          <p>
            Start a server with <code>curl -fsSL https://ssdiskdb.js.org/install.sh | bash</code> (Windows:{" "}
            <code>irm https://ssdiskdb.js.org/install.ps1 | iex</code>), register your app with{" "}
            <code>ssdiskdb server add my-app</code>, then:
          </p>
          <Tabs groupId="language" queryString="lang">
            {quickStarts.map((entry) => (
              <TabItem key={entry.value} value={entry.value} label={entry.label}>
                <CodeBlock language="bash">{entry.install}</CodeBlock>
                <CodeBlock language={entry.language}>{entry.code}</CodeBlock>
              </TabItem>
            ))}
          </Tabs>
          <p>
            Data written one way is read by all the others. Step by step:{" "}
            <Link to="/guides/get-started-python/">Python</Link>, <Link to="/guides/get-started-go/">Go</Link>,{" "}
            <Link to="/sdks/nodejs/">Node.js</Link>.
          </p>
        </section>
      </main>
    </Layout>
  );
}
