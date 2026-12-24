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
  { title: "Node.js", to: "/nodejs/", install: "npm install @manojgowdain/ssdiskdb@0.5", text: "JavaScript and TypeScript, embedded in your process or connected to a server. Every feature." },
  { title: "Python", to: "/python/", install: "pip install ssdiskdb", text: "Synchronous and asyncio clients with type hints. Python 3.9+." },
  { title: "Go", to: "/go/", install: "go get github.com/manojgowdain/ssdiskdb-go", text: "Context on every call, typed values, standard library only. Go 1.21+." },
  { title: "Any language", to: "/rest-api/", install: "curl -u my-app:<api-key> localhost:8971/v1/get/user:1", text: "Plain HTTP: one URL per operation, with an OpenAPI description to generate a client." },
  { title: "Redis libraries", to: "/resp/", install: "redis://my-app:<api-key>@localhost:6379", text: ".NET, PHP, Ruby and others: keep the Redis client you already use." },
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

const preview: Array<{ title: string; to: string; text: string }> = [
  { title: "About 52,000 reads a second", to: "/architecture/benchmarks/", text: "And 38,000 writes, on a four-core laptop with 64 connections. 1.3 to 2.2 times faster than 0.5 through the same client." },
  { title: "Rust engine", to: "/ssdiskdb-1-0/#stack", text: "One program on Google LevelDB, without a runtime to install. It used 16 MiB of memory where 0.5 used 103 MiB." },
  { title: "Go dashboard and CLI", to: "/cli/#preview", text: "Set up, check and manage a server from your own computer, through SSH or Docker." },
  { title: "Five client libraries", to: "/sdks/", text: "Node.js, Python, Go, Rust and Java, over gRPC, HTTP or HTTPS. Redis libraries connect unchanged." },
];

const architecture = `Usual cache:   Application → Redis / RAM → Database
SSDiskDB:      Application → SSDiskDB → cache (RAM, optional) → LevelDB → SSD / NVMe`;

const requestFlow = `API request
  → SSDiskDB: cache hit? → yes → return the data
  → no → load from the primary database
  → store it in SSDiskDB
  → return the data`;

const docsStoryFlow = "Before:  editor ──every keystroke──▶ primary database        (thousands of small writes)\n\nAfter:   editor ──every keystroke──▶ SSDiskDB (SSD, atomic)  (fast, durable, cheap)\n                                        │\n                                        └──every 30 s, only changed docs──▶ primary database";
const docsStorySave = "import { connect } from \"@manojgowdain/ssdiskdb\";\n\nconst db = await connect(process.env.SSDISKDB_URL);\n\n// Called by the editor on every change (debounced to about once a second).\n// baseVersion is the version the editor last loaded or saved.\nexport async function saveDraft(docId, baseVersion, content) {\n  const version = baseVersion + 1;\n  const { ok } = await db.atomic({\n    // Only if nobody else saved this document since we last read it...\n    checks: [{ key: `ver:${docId}`, equals: baseVersion }],\n    // ...write all three together, or none of them.\n    operations: [\n      { type: \"set\", key: `doc:${docId}`, value: { version, content } },\n      { type: \"incr\", key: `ver:${docId}` },\n      { type: \"hset\", key: \"docs:dirty\", field: docId, value: version }\n    ]\n  });\n  return ok ? { saved: true, version } : { saved: false, conflict: true };\n}";
const docsStorySync = "// A background worker, every 30 seconds.\nasync function syncToDatabase() {\n  const dirty = await db.hgetall(\"docs:dirty\"); // { docId: version, ... }\n  for (const docId of Object.keys(dirty)) {\n    const doc = await db.get(`doc:${docId}`);\n    await sql`UPDATE documents SET content = ${doc.content}, version = ${doc.version}\n              WHERE id = ${docId} AND version < ${doc.version}`;\n    // Clear the flag only if no one saved again while we were writing.\n    await db.atomic({\n      checks: [{ key: \"docs:dirty\", field: docId, equals: doc.version }],\n      operations: [{ type: \"hdel\", key: \"docs:dirty\", field: docId }]\n    });\n  }\n}\nsetInterval(syncToDatabase, 30_000);";
const docsStoryCas = "// Rename only if the title is still the one this user saw.\nconst renamed = await db.cas(`title:${docId}`, \"Q1 plan\", \"Q1 plan (final)\");";

const quickStarts: Array<{ value: string; label: string; language: string; install: string; code: string }> = [
  {
    value: "node", label: "Node.js", language: "js", install: "npm install @manojgowdain/ssdiskdb@0.5",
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

        <section id="ssdiskdb-1-0" className={styles.section}>
          <Heading as="h2">SSDiskDB 1.0 preview: a new engine in Rust</Heading>
          <p>
            The database engine is rewritten in Rust, the dashboard and command line in Go. It opens 0.5 data folders as
            they are. <Link to="/ssdiskdb-1-0/">See what is new</Link> or{" "}
            <Link to="/guides/install-1-0/">try it with Docker</Link>. The released version is still 0.5.
          </p>
          <div className={styles.grid}>
            {preview.map((entry) => <Card key={entry.title} title={entry.title} to={entry.to}>{entry.text}</Card>)}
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

        <section id="real-world-example" className={styles.section}>
          <Heading as="h2">A real-world example: autosave for a Notion-style docs app</Heading>
          <p>
            Here is the kind of problem SSDiskDB was built for, told as the questions a team would ask on the way.
          </p>

          <Heading as="h3" id="story-problem">What is the problem?</Heading>
          <p>
            Imagine you are building a document editor like Notion, Google Docs or Confluence. People expect their work to
            be saved as they type: no Save button, nothing lost if the tab closes. So the editor sends the document to the
            server every second or two while someone is typing.
          </p>
          <p>
            Every one of those saves is a write. With 1,000 people typing and one save every two seconds, that is 500
            writes a second, all day, mostly rewriting the same few documents. Most of these writes are overwritten a
            moment later by the next one.
          </p>

          <Heading as="h3" id="story-database">Why not write every save to the main database?</Heading>
          <p>
            You can, and it works at first. But the primary database (Postgres, MySQL, MongoDB) does the most expensive
            work for each write: indexes, transaction logs, replication to replicas. Paying that 500 times a second for
            drafts no one will read in that form overloads the database, and you end up buying a bigger one just to absorb
            autosaves.
          </p>

          <Heading as="h3" id="story-redis">Why not put Redis in front?</Heading>
          <p>
            A RAM cache takes the load off, but now every open draft has to live in memory, and RAM is the most expensive
            place to keep data that grows. Documents are large, and people leave hundreds of them open. If the cache
            restarts before it has written to the database, the latest edits are gone unless you also configure and pay
            for persistence.
          </p>

          <Heading as="h3" id="story-ssdiskdb">Where does SSDiskDB go?</Heading>
          <p>
            In the middle. The editor writes every save to SSDiskDB, which keeps it on the server&apos;s SSD or NVMe. A
            write is a fast local disk write instead of a round trip through the main database, and it is already on disk,
            so a restart does not lose it. Only the drafts being opened right now need to be in RAM, through SSDiskDB&apos;s
            optional cache. A background worker then copies the changed documents to the main database every 30 seconds.
          </p>
          <CodeBlock language="text">{docsStoryFlow}</CodeBlock>

          <Heading as="h3" id="story-conflicts">What stops two tabs from overwriting each other?</Heading>
          <p>
            This is where the <Link to="/api/transactions/">Transaction API</Link> comes in. The same person often has the
            document open in two tabs, or two colleagues edit at once. If the older tab saves last, it silently wipes out
            the newer text. That is the classic lost update.
          </p>
          <p>
            Each document carries a version number. A save says &quot;I am editing version 7&quot;, and{" "}
            <Link to="/api/transactions/#atomic"><code>atomic()</code></Link> writes it only if the document is still at
            version 7. In the same step it stores the new text, bumps the version and marks the document as changed. All
            three happen together or not at all, in one round trip, with no lock held while your code runs:
          </p>
          <CodeBlock language="js" title="save.js">{docsStorySave}</CodeBlock>
          <p>
            A tab that is behind gets <code>{"{ saved: false, conflict: true }"}</code>, reloads the latest version and
            asks the user to merge, instead of overwriting someone&apos;s work. For a single value, such as renaming the
            document, <Link to="/api/transactions/#cas"><code>cas()</code></Link> (compare-and-set) is enough:
          </p>
          <CodeBlock language="js">{docsStoryCas}</CodeBlock>

          <Heading as="h3" id="story-sync">When does the main database get the data?</Heading>
          <p>
            The worker reads the list of changed documents, writes each one to the main database once, and clears its flag.
            The flag is cleared with another <code>atomic()</code> check, so if someone typed again while the worker was
            busy, the flag stays and the newer text goes out on the next round. Nothing is lost between the two steps:
          </p>
          <CodeBlock language="js" title="sync.js">{docsStorySync}</CodeBlock>
          <p>
            Thirty seconds of typing, maybe fifteen autosaves, becomes one write to the main database. Documents no one
            touched are not written at all.
          </p>

          <Heading as="h3" id="story-savings">What does it save?</Heading>
          <ul>
            <li>
              <strong>Database load.</strong> In the example above, 500 writes a second becomes at most one write per
              changed document every 30 seconds, about 33 a second even if all 1,000 people keep typing.
            </li>
            <li>
              <strong>RAM.</strong> Drafts live on SSD, which costs a fraction of RAM per gigabyte. Only the hottest
              documents need memory, and you choose how much with the cache size.
            </li>
            <li>
              <strong>Lost work.</strong> Every save is on disk the moment it is acknowledged, and version checks stop
              tabs from overwriting each other.
            </li>
          </ul>

          <Heading as="h3" id="story-tradeoffs">What should you know before doing this?</Heading>
          <p>
            Until the worker has synced it, the newest text exists only in SSDiskDB, so for those 30 seconds SSDiskDB is the
            source of truth for drafts. Run it on a reliable disk, start it with <code>--durability sync</code> if a power
            cut must not lose the last writes, and use <Link to="/features/backup-restore/">scheduled backups</Link>.
            SSDiskDB is a single server today, so every app server should connect to the same one. The full pattern
            for reads is in the <Link to="/use-cases/caching/">caching guide</Link>.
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
