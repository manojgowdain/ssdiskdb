// Checks the built site: every page this domain ever published still answers,
// here or by sending visitors to its new place, and the things that programs
// depend on (installers, llms.txt, the link in the client's error) are there.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { published } from "../plugins/moved-pages.mjs";
import { JS_SITE, WEBSITE, movedTo } from "../website.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(root, "build");
const failures = [];
const fail = (message) => failures.push(message);
const read = (file) => (existsSync(join(build, file)) ? readFileSync(join(build, file), "utf8") : (fail(`${file} is missing`), ""));
const page = (route) => read(join(route, "index.html"));

// The pages of this site. Add new ones; a page that goes away needs a redirect.
const here = [
  "/", "/install/", "/connect/", "/nodejs/", "/bun/", "/deno/", "/browser/", "/typescript/",
  "/examples/", "/examples/cache/", "/examples/transactions/", "/how-to/nodejs/store-user-sessions/", "/how-to/nodejs/build-a-job-queue/",
  "/how-to/nodejs/build-a-leaderboard/", "/how-to/nodejs/rate-limit-requests/", "/how-to/nodejs/count-unique-visitors/", "/how-to/nodejs/record-an-event-log/",
  "/ai/overview/", "/ai/memory/", "/ai/caching/", "/ai/agents/", "/ai/rag/", "/ai/limits-and-usage/", "/ai/frameworks/",
  "/frameworks/", "/frameworks/express/", "/frameworks/fastify/", "/frameworks/nextjs/", "/frameworks/nestjs/", "/frameworks/hono/",
  "/api/", "/api/client/", "/api/queues/", "/api/messaging/", "/api/locks/", "/api/strings/", "/api/counters/", "/api/keys/", "/api/hashes/",
  "/api/lists/", "/api/sets/", "/api/sorted-sets/", "/api/transactions/", "/api/rate-limiting/", "/api/json/", "/api/streams/", "/api/geospatial/",
  "/api/bits/", "/api/distinct-counters/", "/api/server/", "/guides/upgrade-to-1-0/", "/embedded/",
  "/legacy/options/", "/legacy/methods/", "/legacy/server/", "/legacy/cli/", "/legacy/dashboard/", "/legacy/backup/", "/legacy/older-versions/"
];
const sitemap = read("sitemap.xml");
for (const route of here) {
  if (!page(route).includes(`rel="canonical" href="${JS_SITE}${route}"`)) fail(`${route}: no page, or not the right canonical link`);
  if (!sitemap.includes(`<loc>${JS_SITE}${route}</loc>`)) fail(`${route}: not in sitemap.xml`);
}
let moved = 0;
for (const route of published.filter((route) => !here.includes(route))) {
  moved++;
  if (!page(route).includes(`rel="canonical" href="${movedTo(route)}"`)) fail(`${route}: does not lead to ${movedTo(route)}`);
  if (sitemap.includes(`<loc>${JS_SITE}${route}</loc>`)) fail(`${route}: moved, but still in sitemap.xml`);
}
if (moved < 200) fail(`only ${moved} moved pages: scripts/published-urls.json is not complete`);

// Every public method of the client has a place in the reference.
const types = readFileSync(join(root, "../node-sdk/src/types.ts"), "utf8");
const client = types.slice(types.indexOf("export interface SSDiskDBClient {"));
const reference = readdirSync(join(root, "content/api")).filter((name) => name.endsWith(".md")).map((name) => readFileSync(join(root, "content/api", name), "utf8")).join("\n");
const methods = [...new Set([...client.slice(0, client.indexOf("\n}")).matchAll(/^  ([a-zA-Z]+)[<(]/gm)].map((match) => match[1]))];
for (const method of methods) if (!new RegExp(`\\{#${method}\\}|\`${method}[(\`]`).test(reference)) fail(`content/api: ${method} is not documented`);

if (read("CNAME").trim() !== "ssdiskdb.js.org") fail("CNAME must be ssdiskdb.js.org");
for (const script of ["install.sh", "docker-install.sh", "install.ps1"]) read(script); // documented installer URLs
if (!page("/guides/upgrade-to-1-0/").includes('id="node-sdk"')) fail("/guides/upgrade-to-1-0/#node-sdk is in the client's error message and must exist");
if (!read("robots.txt").includes(`Sitemap: ${JS_SITE}/sitemap.xml`)) fail("robots.txt must point at the sitemap");
if (!read("llms.txt").includes(`${WEBSITE}/ai/`)) fail("llms.txt must link to the guide for AI agents");

if (failures.length) {
  console.error(`check-site: ${failures.length} problem(s)\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`check-site: ${here.length} pages, ${moved} moved pages and ${methods.length} client methods are fine`);
