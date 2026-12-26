import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { Brand } from "../components/Brand";
import { Icon, type IconName } from "../components/Icon";
import { useSession } from "../session";
import { Overview } from "../pages/Overview";
import { Keys } from "../pages/Keys";
import { Operations } from "../pages/Operations";
import { PubSub } from "../pages/PubSub";
import { Queues, Streams, Locks } from "../pages/Modules";
import { Storage } from "../pages/Storage";
import { Backups } from "../pages/Backups";
import { Servers } from "../pages/Servers";
import { Accounts } from "../pages/Accounts";
import { Audit } from "../pages/Audit";
import { Connect } from "../pages/Connect";
import { Settings } from "../pages/Settings";

interface PageInfo { id: string; label: string; intro: string; icon: IconName; group: "Data" | "Server" | "You"; render: () => ReactNode }

const PAGES: PageInfo[] = [
  { id: "overview", label: "Overview", intro: "What this database is doing right now.", icon: "overview", group: "Data", render: () => <Overview /> },
  { id: "keys", label: "Keys", intro: "Find, change and expire what is stored.", icon: "keys", group: "Data", render: () => <Keys /> },
  { id: "operations", label: "Operations", intro: "Run a single command and see its reply.", icon: "operations", group: "Data", render: () => <Operations /> },
  { id: "pubsub", label: "Pub/Sub", intro: "Watch messages go by, or send one.", icon: "pubsub", group: "Data", render: () => <PubSub /> },
  { id: "queues", label: "Queues", intro: "Jobs waiting, running, done and failed.", icon: "queues", group: "Data", render: () => <Queues /> },
  { id: "streams", label: "Streams", intro: "Event topics and how far each consumer group has read.", icon: "streams", group: "Data", render: () => <Streams /> },
  { id: "locks", label: "Locks", intro: "Who holds each lock and leadership, and until when.", icon: "locks", group: "Data", render: () => <Locks /> },
  { id: "storage", label: "Storage", intro: "How much space is used, and by what.", icon: "storage", group: "Server", render: () => <Storage /> },
  { id: "backups", label: "Backups", intro: "Copies of your data, here and in your own bucket.", icon: "backups", group: "Server", render: () => <Backups /> },
  { id: "servers", label: "Allowed servers", intro: "Which applications may connect, and their keys.", icon: "servers", group: "Server", render: () => <Servers /> },
  { id: "accounts", label: "Accounts", intro: "Who can sign in to this dashboard.", icon: "accounts", group: "Server", render: () => <Accounts /> },
  { id: "audit", label: "Audit log", intro: "Who changed what through this dashboard, and when.", icon: "audit", group: "Server", render: () => <Audit /> },
  { id: "connect", label: "Connect", intro: "Code to paste into your application.", icon: "connect", group: "You", render: () => <Connect /> },
  { id: "settings", label: "Settings", intro: "How the dashboard looks and refreshes for you.", icon: "settings", group: "You", render: () => <Settings /> }
];

/** "#/keys?search=user" names the page and, after "?", what the page starts with. */
function readHash(): { page: string; query: string } {
  const [page, query = ""] = window.location.hash.replace(/^#\/?/, "").split("?");
  return { page, query };
}

export function Shell() {
  const { session, refresh } = useSession();
  const pages = PAGES.filter(({ id }) => {
    if (id === "servers" || id === "storage") return !session.remote;
    if (id === "accounts" || id === "backups") return !session.remote && session.role === "admin";
    if (id === "audit") return session.role === "admin";
    return true;
  });
  const [place, setPlace] = useState(readHash);
  const [menuOpen, setMenuOpen] = useState(false);
  const page = pages.find(({ id }) => id === place.page) ?? pages[0];

  useEffect(() => {
    const onHash = () => { setPlace(readHash()); setMenuOpen(false); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => { document.title = `${page.label} · SSDiskDB Insights`; }, [page.label]);

  const signOut = async () => {
    await api.logout().catch(() => undefined);
    refresh();
  };

  return (
    <div className="shell">
      <aside className={menuOpen ? "sidebar open" : "sidebar"}>
        <div className="sidebar-head">
          <Brand compact />
          <button type="button" className="ghost menu-button" aria-expanded={menuOpen} aria-controls="dashboard-menu" onClick={() => setMenuOpen(!menuOpen)}>
            <Icon name={menuOpen ? "close" : "menu"} />Menu
          </button>
        </div>
        <div className="sidebar-body" id="dashboard-menu">
          <nav aria-label="Dashboard">
            {(["Data", "Server", "You"] as const).map((group) => {
              const items = pages.filter((item) => item.group === group);
              return items.length > 0 && (
                <div key={group} className="nav-group">
                  <span className="nav-title" aria-hidden="true">{group}</span>
                  {items.map((item) => (
                    <a key={item.id} href={`#/${item.id}`} aria-current={page.id === item.id ? "page" : undefined} onClick={() => setMenuOpen(false)}>
                      <Icon name={item.icon} />{item.label}
                    </a>
                  ))}
                  {group === "You" && <a href="https://ssdiskdb.manojgowda.in/docs/" target="_blank" rel="noreferrer"><Icon name="docs" />Documentation<Icon name="external" size={13} /></a>}
                </div>
              );
            })}
          </nav>
          <div className="who">
            <span className="user">{session.username}</span>
            <span className="badges">
              <span className={`badge role-${session.role}`}>{session.role}</span>
              {session.remote && <span className="badge">remote</span>}
            </span>
            {session.connection && <span className="muted small connection" title={session.connection}>{session.connection}</span>}
            <button type="button" className="ghost" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </aside>
      <main className="content">
        <header className="page-head">
          <h1>{page.label}</h1>
          <p className="muted">{page.intro}</p>
        </header>
        <div key={`${page.id}?${place.query}`}>{page.render()}</div>
      </main>
    </div>
  );
}
