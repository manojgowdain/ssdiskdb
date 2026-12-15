// One page per language (/go/, /python/, /nodejs/): install, a first program, and every
// part of the documentation opened in that language. Visiting the page also selects the
// language on every code tab of the site.
import { useEffect, type ReactNode } from "react";
import Link from "@docusaurus/Link";
import Layout from "@theme/Layout";
import CodeBlock from "@theme/CodeBlock";
import Heading from "@theme/Heading";
import styles from "./LanguageLanding.module.css";

export interface LanguageLink { title: string; to: string; text: string }

export interface LanguagePage {
  /** The value of the site-wide language tabs: node, python or go. */
  tab: "node" | "python" | "go";
  name: string;
  title: string;
  description: string;
  lead: ReactNode;
  install: string;
  requirements: string;
  codeLanguage: string;
  quickStart: string;
  output: string;
  packageLinks: Array<{ label: string; href: string }>;
  start: LanguageLink[];
  features: LanguageLink[];
  guides: LanguageLink[];
  articles: LanguageLink[];
  redis: { library: string; text: string };
  facts: Array<{ term: string; value: string }>;
  /** Set when the pages' tabs are named after another language (Bun and Deno use the Node.js tab). */
  tabLabel?: string;
  /** What does not work in this runtime, shown under the first program. */
  limits?: ReactNode;
  /** Replaces the default "start a server" paragraph. */
  setup?: ReactNode;
}

const STORAGE_KEY = "docusaurus.tab.language";

/** Adds ?lang=<tab> so the page opens on this language; keeps any #anchor. */
function inLanguage(to: string, tab: string): string {
  if (/^https?:/.test(to)) return to;
  const [path, hash] = to.split("#");
  return `${path}${path.includes("?") ? "&" : "?"}lang=${tab}${hash ? `#${hash}` : ""}`;
}

function Cards({ links, tab }: { links: LanguageLink[]; tab: string }) {
  return (
    <div className={styles.grid}>
      {links.map((link) => (
        <Link key={link.to} className={styles.card} to={inLanguage(link.to, tab)}>
          <span className={styles.cardTitle}>{link.title}</span>
          <span className={styles.cardText}>{link.text}</span>
        </Link>
      ))}
    </div>
  );
}

export default function LanguageLanding({ page }: { page: LanguagePage }): ReactNode {
  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_KEY, page.tab); } catch { /* private mode */ }
  }, [page.tab]);

  return (
    <Layout title={page.title} description={page.description}>
      <header className={styles.hero}>
        <div className="container">
          <p className={styles.eyebrow}>SSDiskDB for {page.name}</p>
          <Heading as="h1" className={styles.heading}>{page.title}</Heading>
          <p className={styles.lead}>{page.lead}</p>
          <div className={styles.install}>
            <CodeBlock language="bash">{page.install}</CodeBlock>
          </div>
          <ul className={styles.pills}>
            {page.packageLinks.map((link) => <li key={link.href}><a href={link.href}>{link.label}</a></li>)}
          </ul>
        </div>
      </header>

      <main className="container margin-vert--lg">
        <section className={styles.section} id="quick-start">
          <Heading as="h2">Your first program</Heading>
          {page.setup ?? <p>
            Start a server once with <code>curl -fsSL https://ssdiskdb.js.org/install.sh | bash</code> (Windows:{" "}
            <code>irm https://ssdiskdb.js.org/install.ps1 | iex</code>) and register your app with{" "}
            <code>ssdiskdb server add my-app</code>, which prints its API key. The dashboard's Connect page at{" "}
            <code>http://localhost:8971</code> shows the exact address to paste.
          </p>}
          <div className={styles.split}>
            <CodeBlock language={page.codeLanguage} title="Code">{page.quickStart}</CodeBlock>
            <CodeBlock language="text" title="Output">{page.output}</CodeBlock>
          </div>
          {page.limits && <div className="alert alert--warning margin-vert--md" role="note">{page.limits}</div>}
          <dl className={styles.facts}>
            {page.facts.map((fact) => (
              <div key={fact.term}><dt>{fact.term}</dt><dd>{fact.value}</dd></div>
            ))}
          </dl>
        </section>

        <section className={styles.section} id="start">
          <Heading as="h2">Start here</Heading>
          <Cards links={page.start} tab={page.tab} />
        </section>

        <section className={styles.section} id="features">
          <Heading as="h2">Data types and features in {page.name}</Heading>
          <p>
            {page.tabLabel
              ? <>Each page opens on the {page.tabLabel} tab: that code runs unchanged in {page.name}. You chose {page.tabLabel} by visiting this page, so every other page of the documentation opens on it too.</>
              : <>Each page opens on the {page.name} tab. You chose {page.name} by visiting this page, so every other page of the documentation does too; pick another tab on any page to switch.</>}
          </p>
          <Cards links={page.features} tab={page.tab} />
        </section>

        <section className={styles.section} id="guides">
          <Heading as="h2">Guides</Heading>
          <Cards links={page.guides} tab={page.tab} />
        </section>

        <section className={styles.section} id="redis">
          <Heading as="h2">Already using {page.redis.library}?</Heading>
          <p>{page.redis.text}</p>
          <p><Link to={inLanguage("/resp/", page.tab)}>Redis compatibility: commands, sign-in and limits</Link></p>
        </section>

        <section className={styles.section} id="articles">
          <Heading as="h2">Articles</Heading>
          <Cards links={page.articles} tab={page.tab} />
        </section>
      </main>
    </Layout>
  );
}

/** Pages every language links to, in that language. */
export const commonFeatures: LanguageLink[] = [
  { title: "Strings and keys", to: "/features/strings/", text: "get, set, mget, mset, scan, conditional writes" },
  { title: "Expiry (TTL)", to: "/features/ttl-expiration/", text: "Expire keys, fields and members; read the time left" },
  { title: "Hashes", to: "/features/hashes/", text: "Objects with fields, counters and per-hash expiry" },
  { title: "Lists", to: "/features/lists/", text: "Queues and stacks with push, pop and range" },
  { title: "Sets", to: "/features/sets/", text: "Unique members, membership and set algebra" },
  { title: "Sorted sets", to: "/features/sorted-sets/", text: "Leaderboards and ranked ranges" },
  { title: "JSON documents", to: "/features/json/", text: "Read and update a path inside a stored document" },
  { title: "Streams", to: "/features/streams/", text: "Append-only event logs with ranges" },
  { title: "Transactions", to: "/features/transactions/", text: "atomic batches with checks, and compare-and-set" },
  { title: "Geospatial", to: "/features/geospatial/", text: "Store places and search by distance" },
  { title: "Bitmaps", to: "/features/bit-operations/", text: "Flags and counts in compact bits" },
  { title: "API reference", to: "/api/", text: "All 94 operations with real answers" }
];
