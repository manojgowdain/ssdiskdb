// Post-build check for ssdiskdb.js.org: every URL the old static site
// published still resolves, and each page carries the metadata search engines
// and link previews need. Run after `docusaurus build` (npm run build does).
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(root, "build");
const origin = "https://ssdiskdb.js.org";

// The URLs published by the pre-Docusaurus site (do not remove entries:
// external links and search results point at them).
const legacyRoutes = [
  "/", "/features/", "/features/leveldb-storage/", "/features/persistent-storage/", "/features/in-memory-cache/",
  "/features/ttl-expiration/", "/features/batch-operations/", "/features/strings/", "/features/hashes/",
  "/features/lists/", "/features/sets/", "/features/sorted-sets/", "/features/bit-operations/", "/features/geospatial/",
  "/features/json/", "/features/streams/", "/features/publish-subscribe/", "/protocols/", "/api/", "/grpc/",
  "/rest-api/", "/resp/", "/security/", "/security/tls/", "/security/authentication/", "/cli/", "/dashboard/",
  "/sdks/", "/sdks/nodejs/", "/architecture/", "/performance/", "/monitoring/", "/use-cases/",
  "/use-cases/redis-alternative/", "/use-cases/caching/", "/guides/how-to-install-ssdiskdb/",
  "/guides/how-to-set-ttl-in-ssdiskdb/", "/guides/how-to-use-pubsub/", "/guides/how-to-connect-ssdiskdb-using-grpc/",
  "/guides/how-to-use-http-api/", "/guides/how-to-enable-tls/", "/guides/how-to-run-ssdiskdb-with-docker/",
  "/guides/how-to-store-json/", "/guides/how-to-use-ssdiskdb-as-cache/", "/troubleshooting/ttl-not-working/",
  "/troubleshooting/connection-refused/", "/questions/what-is-ssdiskdb/", "/questions/is-ssdiskdb-a-redis-alternative/",
  "/questions/does-ssdiskdb-support-ttl/", "/questions/does-ssdiskdb-support-https/",
  "/questions/how-does-ssdiskdb-store-data/", "/questions/how-to-connect-ssdiskdb/", "/guides/how-to-use-hashes/",
  "/guides/", "/questions/", "/troubleshooting/", "/developer-tools/",
];
// /ai/ is the integration guide for AI coding agents ("read https://ssdiskdb.js.org/ai/ and integrate it").
// Pages added since: the language entry points, the API reference and the operations guides.
const currentRoutes = [
  "/sdks/python/", "/sdks/go/", "/guides/get-started-python/", "/guides/get-started-go/",
  "/api/strings/", "/api/counters/", "/api/keys/", "/api/hashes/", "/api/lists/", "/api/sets/", "/api/sorted-sets/",
  "/api/transactions/", "/api/json/", "/api/streams/", "/api/geospatial/", "/api/bits/", "/api/distinct-counters/",
  "/api/server/", "/guides/run-in-background/", "/guides/backup-to-s3/", "/features/backup-restore/",
  "/guides/migrate-from-redis/", "/redis-alternative/", "/developer/", "/go/", "/python/", "/nodejs/", "/bun/", "/deno/", "/commands/", "/commands/hgetall/", "/commands/zincrby/", "/how-to/", "/how-to/go/rate-limit-requests/", "/how-to/python/build-a-job-queue/", "/how-to/nodejs/store-user-sessions/",
];
const routes = [...legacyRoutes, ...currentRoutes, "/reference/", "/ai/"];

const failures = [];
const fail = (message) => failures.push(message);
const read = (file) => readFileSync(join(build, file), "utf8");

if (!existsSync(build)) {
  console.error("check-site: build/ is missing; run `docusaurus build` first.");
  process.exit(1);
}

const sitemap = existsSync(join(build, "sitemap.xml")) ? read("sitemap.xml") : "";
if (!sitemap) fail("sitemap.xml is missing");

for (const route of routes) {
  const file = join(route.slice(1), "index.html");
  if (!existsSync(join(build, file))) {
    fail(`${route}: no page (expected build/${file})`);
    continue;
  }
  const html = read(file);
  const canonical = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/)?.[1];
  if (canonical !== `${origin}${route}`) fail(`${route}: canonical is ${canonical ?? "missing"}`);
  const description = html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/)?.[1] ?? "";
  if (description.length < 50) fail(`${route}: meta description is missing or too short`);
  if (!/<title[^>]*>[^<]{10,}<\/title>/.test(html)) fail(`${route}: <title> is missing or too short`);
  if (!/property="og:image"[^>]+content="https:\/\/ssdiskdb\.js\.org\/images\/og-image\.png"/.test(html)) fail(`${route}: og:image is missing`);
  if (!sitemap.includes(`<loc>${origin}${route}</loc>`)) fail(`${route}: not in sitemap.xml`);
}

if (read("CNAME").trim() !== "ssdiskdb.js.org") fail("CNAME must be ssdiskdb.js.org");
// `curl -fsSL https://ssdiskdb.js.org/install.sh | bash` is the documented installer URL.
for (const script of ["install.sh", "docker-install.sh", "install.ps1"]) {
  if (!existsSync(join(build, script)) || !(script.endsWith(".ps1") || read(script).startsWith("#!"))) fail(`${script} must be served from the site root`);
}
if (!read("robots.txt").includes(`Sitemap: ${origin}/sitemap.xml`)) fail("robots.txt must point at the sitemap");
// llms.txt (https://llmstxt.org) is where AI tools look first; it must lead to the agent guide.
if (!existsSync(join(build, "llms.txt")) || !read("llms.txt").startsWith("# SSDiskDB") || !read("llms.txt").includes(`${origin}/ai/`)) {
  fail("llms.txt must be served from the site root and link to /ai/");
}
const home = read("index.html");
for (const link of ["https://www.npmjs.com/package/@manojgowdain/ssdiskdb", "https://jsr.io/@manojgowdain/ssdiskdb", "https://pypi.org/project/ssdiskdb/", "https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go", "/guides/get-started-python/", "/guides/get-started-go/", "/ai/"]) {
  if (!home.includes(link)) fail(`home page must link to ${link}`);
}

if (failures.length) {
  console.error(`check-site: ${failures.length} problem(s)\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`check-site: ${routes.length} routes present with canonical URLs, descriptions and sitemap entries.`);
