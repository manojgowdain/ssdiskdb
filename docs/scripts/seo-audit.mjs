// SEO audit of the built site: one row per HTML page with its title,
// description, H1s, canonical, Open Graph / Twitter tags, JSON-LD types and
// images without alt text, plus duplicate titles and descriptions.
//
//   node scripts/seo-audit.mjs            # summary
//   node scripts/seo-audit.mjs --json     # every page
//   node scripts/seo-audit.mjs --strict   # exit 1 on errors (used by `npm run build`)
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = join(root, "build");
const origin = "https://ssdiskdb.js.org";
const args = new Set(process.argv.slice(2));

if (!existsSync(build)) {
  console.error("seo-audit: build/ is missing; run `docusaurus build` first.");
  process.exit(1);
}

function* htmlFiles(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "assets") continue;
      yield* htmlFiles(full);
    } else if (name === "index.html") {
      yield full;
    }
  }
}

const decode = (text) => text.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const meta = (html, attr, name) => {
  const tag = html.match(new RegExp(`<meta[^>]*${attr}="${name}"[^>]*>`, "i"))?.[0];
  return tag ? decode(tag.match(/content="([^"]*)"/)?.[1] ?? "") : undefined;
};
const strip = (html) => decode(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

const pages = [];
for (const file of htmlFiles(build)) {
  const route = `/${relative(build, dirname(file)).split(sep).join("/")}/`.replace(/^\/\/$/, "/").replace(/^\/\.\/$/, "/");
  const html = readFileSync(file, "utf8");
  if (html.includes('http-equiv="refresh"')) continue; // a page that moved to the website
  const robots = meta(html, "name", "robots") ?? "";
  if (route.startsWith("/search/")) continue; // internal search page (noindex)
  const jsonLd = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].flatMap((match) => {
    try {
      const data = JSON.parse(match[1]);
      const items = Array.isArray(data) ? data : data["@graph"] ?? [data];
      return items.map((item) => item["@type"]).flat();
    } catch {
      return ["INVALID"];
    }
  });
  pages.push({
    route,
    title: decode(html.match(/<title[^>]*>([^<]*)<\/title>/)?.[1] ?? ""),
    description: meta(html, "name", "description") ?? "",
    h1: [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((match) => strip(match[1])),
    canonical: html.match(/<link[^>]*rel="canonical"[^>]*href="([^"]+)"/)?.[1],
    ogTitle: meta(html, "property", "og:title"),
    ogDescription: meta(html, "property", "og:description"),
    ogImage: meta(html, "property", "og:image"),
    twitterCard: meta(html, "name", "twitter:card"),
    jsonLd,
    imagesWithoutAlt: [...html.matchAll(/<img(?![^>]*\balt=)[^>]*>/g)].length,
    noindex: /noindex/.test(robots)
  });
}

const errors = [];
const warnings = [];
const count = (key) => {
  const seen = new Map();
  for (const page of pages) if (!page.noindex) seen.set(page[key], [...(seen.get(page[key]) ?? []), page.route]);
  return [...seen].filter(([value, routes]) => value && routes.length > 1);
};
for (const page of pages) {
  if (page.noindex) continue;
  const where = page.route;
  if (!page.title) errors.push(`${where}: missing <title>`);
  if (page.description.length < 70) errors.push(`${where}: meta description too short (${page.description.length})`);
  if (page.description.length > 170) warnings.push(`${where}: meta description long (${page.description.length})`);
  if (page.title.length > 70) warnings.push(`${where}: title long (${page.title.length}) "${page.title}"`);
  if (page.h1.length !== 1) errors.push(`${where}: ${page.h1.length} H1 elements`);
  if (page.canonical !== `${origin}${page.route}`) errors.push(`${where}: canonical ${page.canonical ?? "missing"}`);
  if (!page.ogTitle || !page.ogDescription || !page.ogImage) errors.push(`${where}: Open Graph tags incomplete`);
  if (page.twitterCard !== "summary_large_image") errors.push(`${where}: twitter:card missing`);
  if (page.imagesWithoutAlt > 0) errors.push(`${where}: ${page.imagesWithoutAlt} image(s) without alt`);
  if (page.jsonLd.includes("INVALID")) errors.push(`${where}: invalid JSON-LD`);
  if (page.jsonLd.length === 0) warnings.push(`${where}: no structured data`);
}
for (const [value, routes] of count("title")) errors.push(`duplicate title "${value}": ${routes.join(", ")}`);
for (const [value, routes] of count("description")) errors.push(`duplicate description: ${routes.join(", ")} ("${value.slice(0, 60)}…")`);

if (args.has("--json")) {
  console.log(JSON.stringify({ pages, errors, warnings }, null, 2));
} else {
  console.log(`seo-audit: ${pages.length} pages, ${errors.length} errors, ${warnings.length} warnings`);
  for (const line of errors) console.log(`  error: ${line}`);
  if (args.has("--warnings")) for (const line of warnings) console.log(`  warning: ${line}`);
}
if (args.has("--strict") && errors.length > 0) process.exit(1);
