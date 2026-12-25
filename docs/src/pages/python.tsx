import type { ReactNode } from "react";
import LanguageLanding, { commonFeatures, type LanguagePage } from "@site/src/components/LanguageLanding";

const page: LanguagePage = {
  tab: "python",
  name: "Python",
  title: "SSDiskDB for Python: Client, Guides and Examples",
  description: "Use SSDiskDB from Python: pip install the client, connect, store dicts with expiry, use asyncio, and open every guide, feature and API page in Python.",
  lead: <>A persistent key-value store and cache for Python apps: dicts and lists in and out, expiry in milliseconds or a <code>timedelta</code>, a synchronous client and an asyncio one, fully typed.</>,
  install: "pip install ssdiskdb",
  requirements: "Python 3.9+",
  codeLanguage: "python",
  quickStart: `import ssdiskdb

with ssdiskdb.connect("ssdiskdb://<api-key>@localhost:8972/my-app") as db:
    # Expires after 30 minutes
    db.set("user:1", {"name": "Asha"}, ttl_ms=30 * 60_000)
    print(db.get("user:1")["name"])

    print(db.incr("views"))`,
  output: "Asha\n1",
  packageLinks: [
    { label: "PyPI: ssdiskdb", href: "https://pypi.org/project/ssdiskdb/" },
    { label: "Source", href: "https://github.com/manojgowdain/ssdiskdb/tree/main/python-sdk" },
    { label: "Python client reference", href: "/sdks/python/" },
  ],
  facts: [
    { term: "Package", value: "ssdiskdb on PyPI" },
    { term: "Version", value: "1.0.0" },
    { term: "Needs", value: "Python 3.9+; brings grpcio and protobuf" },
    { term: "Talks to", value: "An SSDiskDB server over gRPC (default), HTTP or HTTPS" },
  ],
  start: [
    { title: "Get started in Python", to: "/guides/get-started-python/", text: "Server, API key and a working program in five minutes" },
    { title: "Python client reference", to: "/sdks/python/", text: "Every method, option, error and the asyncio client" },
    { title: "Install the server", to: "/guides/how-to-install-ssdiskdb/", text: "Install scripts, the background service, Docker" },
    { title: "Connect over HTTPS", to: "/guides/how-to-enable-tls/#client", text: "ssdiskdb+https:// and ssl_context" },
  ],
  features: commonFeatures,
  guides: [
    { title: "Cache API responses", to: "/guides/how-to-use-ssdiskdb-as-cache/", text: "A cache-aside get_user function" },
    { title: "Set expiry", to: "/guides/how-to-set-ttl-in-ssdiskdb/", text: "ttl_ms, expire, expireat and persist" },
    { title: "Store JSON", to: "/guides/how-to-store-json/", text: "Dicts in, dicts out; jsonget and jsonset by path" },
    { title: "Use hashes", to: "/guides/how-to-use-hashes/", text: "hset, hincrby and hgetall" },
    { title: "Publish and subscribe", to: "/guides/how-to-use-pubsub/", text: "Channels through redis-py" },
    { title: "Back up to S3 or R2", to: "/guides/backup-to-s3/", text: "Schedules, encryption and restore" },
  ],
  redis: {
    library: "redis-py",
    text: "Point redis-py at SSDiskDB's Redis port with redis://my-app:<api-key>@localhost:6379: the same keys the Python client sees, with pipelines, WATCH/MULTI, Pub/Sub and blocking pops. Lua scripts, and so redis-py's Lock, are not supported.",
  },
  articles: [
    { title: "Persistent caching in Python", to: "/blog/python-persistent-cache/", text: "Cache-aside, a decorator with expiry, and asyncio" },
    { title: "redis-py and go-redis with SSDiskDB", to: "/blog/redis-py-and-go-redis-with-ssdiskdb/", text: "Keep your Redis library; what works and what doesn't" },
    { title: "SSDiskDB 0.5 for every language", to: "/blog/ssdiskdb-0-5-every-language/", text: "HTTP API, Redis sign-in, Python and Go clients" },
    { title: "Query SSDiskDB with curl", to: "/blog/query-ssdiskdb-with-curl/", text: "The HTTP API underneath the Python client" },
  ],
};

export default function Python(): ReactNode {
  return <LanguageLanding page={page} />;
}
