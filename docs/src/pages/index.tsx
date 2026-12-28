import type { ReactNode } from "react";
import Link from "@docusaurus/Link";
import CodeBlock from "@theme/CodeBlock";
import Heading from "@theme/Heading";
import Layout from "@theme/Layout";
import TabItem from "@theme/TabItem";
import Tabs from "@theme/Tabs";
import styles from "./index.module.css";

const website = "https://ssdiskdb.manojgowda.in";

const install = [
  { value: "npm", label: "npm", command: "npm install @manojgowdain/ssdiskdb" },
  { value: "bun", label: "Bun", command: "bun add @manojgowdain/ssdiskdb" },
  { value: "deno", label: "Deno (JSR)", command: "deno add jsr:@manojgowdain/ssdiskdb" },
];

const program = `import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app");

await db.set("user:1", { name: "Asha" }, { ttl: 60_000 }); // for one minute
await db.get("user:1");                                    // { name: "Asha" }
await db.incr("visits");                                   // 1`;

const cards = [
  { title: "Get started", to: "/install/", text: "Install the package, connect and store your first key." },
  { title: "Examples", to: "/examples/", text: "Caching, sessions, job queues, rate limits: complete programs that run." },
  { title: "AI applications", to: "/ai/overview/", text: "Chat memory, LLM caching, agents and RAG, with tested code." },
  { title: "Frameworks", to: "/frameworks/", text: "Express, Fastify, Next.js, NestJS and Hono." },
  { title: "API reference", to: "/api/", text: "Every method, with an example and its real answer." },
  { title: "TypeScript", to: "/typescript/", text: "Types are included. Type your values, queues and topics." },
  { title: "Upgrade from 0.5", to: "/guides/upgrade-to-1-0/", text: "What changed in 1.0, and how to move your code and data." },
  { title: "Version 0.5 (legacy)", to: "/embedded/", text: "The database inside your Node.js app: options, server, command line and backups." },
];

export default function Home(): ReactNode {
  return (
    <Layout
      title="SSDiskDB for JavaScript and TypeScript"
      description="The SSDiskDB client for Node.js, Bun, Deno and browsers: install it from npm or JSR, follow tested examples and look up every method."
    >
      <header className={styles.hero}>
        <div className="container">
          <p className={styles.eyebrow}>Node.js, Bun, Deno and browsers</p>
          <Heading as="h1" className={styles.title}>SSDiskDB for JavaScript and TypeScript</Heading>
          <p className={styles.summary}>
            SSDiskDB is an open-source database that keeps your cache, sessions, queues and other fast data on disk, so it survives a restart. This is its JavaScript client.
          </p>
          <div className={styles.actions}>
            <Link className="button button--primary button--lg" to="/install/">Get started</Link>
            <Link className="button button--secondary button--lg" to="/api/">API reference</Link>
          </div>
        </div>
      </header>
      <main className="container margin-vert--lg">
        <section className={styles.section}>
          <Heading as="h2">Install it</Heading>
          <Tabs groupId="runtime">
            {install.map(({ value, label, command }) => (
              <TabItem key={value} value={value} label={label}><CodeBlock language="bash">{command}</CodeBlock></TabItem>
            ))}
          </Tabs>
          <Heading as="h2">Use it</Heading>
          <CodeBlock language="js">{program}</CodeBlock>
          <p>It connects to an SSDiskDB server. No server yet? <Link to={`${website}/install/`}>Install one</Link>.</p>
        </section>
        <section className={styles.section}>
          <Heading as="h2">Find what you need</Heading>
          <div className={styles.grid}>
            {cards.map(({ title, to, text }) => (
              <article key={to} className={styles.card}>
                <Heading as="h3"><Link to={to}>{title}</Link></Heading>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </section>
        <section className={styles.section}>
          <Heading as="h2">Not JavaScript?</Heading>
          <p>
            The <Link to={`${website}/docs/`}>complete SSDiskDB documentation</Link> covers the server, the dashboard, the command line, Python, Go and HTTP.
          </p>
        </section>
      </main>
    </Layout>
  );
}
