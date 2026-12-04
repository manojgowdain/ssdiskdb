import { useEffect, useState } from "react";
import { api } from "../api";
import { Brand } from "../components/Brand";
import { useSession } from "../session";
import { Overview } from "../pages/Overview";
import { Keys } from "../pages/Keys";
import { Operations } from "../pages/Operations";
import { PubSub } from "../pages/PubSub";
import { Servers } from "../pages/Servers";
import { Accounts } from "../pages/Accounts";

type Page = "overview" | "keys" | "operations" | "pubsub" | "servers" | "accounts";

const LABELS: Record<Page, string> = {
  overview: "Overview",
  keys: "Keys",
  operations: "Operations",
  pubsub: "Pub/Sub",
  servers: "Allowed servers",
  accounts: "Accounts"
};

function pageFromHash(available: Page[]): Page {
  const wanted = window.location.hash.replace(/^#\/?/, "") as Page;
  return available.includes(wanted) ? wanted : "overview";
}

export function Shell() {
  const { session, refresh } = useSession();
  const pages: Page[] = ["overview", "keys", "operations", "pubsub"];
  if (!session.remote) pages.push("servers");
  if (!session.remote && session.role === "admin") pages.push("accounts");

  const [page, setPage] = useState<Page>(() => pageFromHash(pages));
  useEffect(() => {
    const onHash = () => setPage(pageFromHash(pages));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  });

  const signOut = async () => {
    await api.logout().catch(() => undefined);
    refresh();
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <Brand compact />
        <nav aria-label="Dashboard">
          {pages.map((item) => (
            <a key={item} href={`#/${item}`} aria-current={page === item ? "page" : undefined}>{LABELS[item]}</a>
          ))}
          <a href="https://ssdiskdb.js.org/" target="_blank" rel="noreferrer">Documentation ↗</a>
        </nav>
        <div className="who">
          <span className="user">{session.username}</span>
          <span className={`badge role-${session.role}`}>{session.role}</span>
          {session.remote && <span className="badge">remote</span>}
          {session.connection && <span className="muted small" title={session.connection}>{session.connection}</span>}
          <button type="button" className="ghost" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <main className="content">
        <h1>{LABELS[page]}</h1>
        {page === "overview" && <Overview />}
        {page === "keys" && <Keys />}
        {page === "operations" && <Operations />}
        {page === "pubsub" && <PubSub />}
        {page === "servers" && <Servers />}
        {page === "accounts" && <Accounts />}
      </main>
    </div>
  );
}
