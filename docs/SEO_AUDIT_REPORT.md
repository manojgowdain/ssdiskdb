# SEO audit and implementation report (2026-12-14)

Scope: https://ssdiskdb.js.org (Docusaurus 3.10 site in `docs/`). Numbers below come from
`npm run build` (which now runs `scripts/check-site.mjs` and `scripts/seo-audit.mjs --strict`),
`npm run check:examples` and `node seo/render-keywords.mjs`. Nothing here claims indexing,
rankings or AI citations: those can only be checked in Search Console, Bing Webmaster Tools or
the search products themselves.

## 1. Pages audited

65 built pages before the change (64 docs pages and the homepage). The baseline was healthier than
expected: every page already had a unique title and description, one H1, a correct canonical URL,
Open Graph tags, `twitter:card` and BreadcrumbList data, plus a sitemap and robots.txt.

Gaps found:

| Gap | Status |
| --- | --- |
| No Organization, WebSite, SoftwareApplication or Article structured data | Fixed |
| Titles mostly 24–40 characters; 14 descriptions over 170 characters | Fixed: titles 45–60 with the site suffix, descriptions 140–160 |
| Internal `/search/` results page listed in the sitemap | Fixed (excluded, and disallowed in robots.txt) |
| No `lastmod` in the sitemap | Fixed (from git; see remaining issues) |
| Navbar logo: a 170 KB PNG on every page, shown at 32 px | Fixed: 2.7 KB `logo-64.png` with width and height |
| No blog, no Redis-alternative landing page | Created |
| Outdated statements on older pages ("no login throttling", "no backups", "limited RESP2 only", "LRU only") | Corrected |
| Several pages' descriptions promised content they did not have | Content added (troubleshooting, install, Docker, HTTP API, hashes, JSON) |
| Section index lists out of sync with their pages | Now generated from page front matter |

## 2. Existing pages optimized

All 64 docs pages: new title (one distinct primary intent each), new description, and therefore new
H1. Content corrections on 17 of them. The homepage got a 156-character description and links to
the blog and landing page. `/questions/what-is-ssdiskdb/` became the AI-readable product overview
(what it is, who it is for, why it exists, how it differs from Redis, install, official resources).

## 3. New pages

- `/redis-alternative/`: landing page (primary keyword "Redis alternative") with a transparent comparison table and an explicit "no benchmark against Redis" statement.
- `/blog/` index with a real H1 and introduction, plus RSS and Atom feeds.
- 30 blog articles (below). Tag pages (8, with descriptions) and the authors page are `noindex, follow` and kept out of the sitemap.

## 4. Keywords

115 keywords in 6 groups ([SEO_KEYWORD_DATABASE.md](SEO_KEYWORD_DATABASE.md), source `seo/keywords.mjs`), each with secondary keywords, intent, a title variation, a meta description variation, a target page that exists, a suggested H1 and an FAQ question. **Search volume and difficulty were not measured**; they need an external tool. The long-tail group has 49 entries, not the 100 the brief asked for: I stopped rather than add near-duplicate variations.

## 5. Blog articles (30)

Strategy and comparison: redis-alternative, redis-alternative-2027, ssdiskdb-vs-redis, reduce-ram-cost-with-disk-based-caching, nodejs-persistent-caching, what-is-disk-based-caching, self-hosted-redis-alternative.

Features and how-to: getting-started-with-ssdiskdb, start-ssdiskdb-server, nodejs-key-value-store, ttl-key-expiration-nodejs, pubsub-nodejs, simple-job-queue-nodejs, rate-limiting-nodejs, nodejs-session-store, leaderboard-with-sorted-sets, atomic-transactions-compare-and-set, backup-and-restore-ssdiskdb, ssdiskdb-production-configuration, run-ssdiskdb-on-a-vps, express-caching-middleware, fastify-caching-plugin, intelligent-caching-lru-lfu, ssdiskdb-architecture-explained, event-log-with-streams, geospatial-nearby-search-nodejs, monitor-ssdiskdb-with-prometheus, json-documents-vs-hashes, use-redis-clients-with-ssdiskdb, bitmaps-and-unique-counts.

**Accuracy:** 36 code blocks are marked `runnable`; `npm run check:examples` executes each against the SDK build and compares its output with the "Output" block under it. All 36 pass. This caught three of my own errors before publishing (a property order, a wrong JSON path syntax claim, an error message prefix). Express, Fastify, express-session and gRPC-server snippets need external packages or a running server and are not executed; their SSDiskDB calls were checked against the source.

## 6. Feature coverage

Every documented feature family has at least one article: strings and keys, JSON values, hashes, lists, sets (via queue and sessions), sorted sets, streams, geospatial, bitmaps and exact-count sets, TTL, Pub/Sub, cache policies, atomic transactions and CAS, backups and export, durability and integrity, monitoring, server mode, gRPC, RESP2 and Redis migration, self-hosting, Express and Fastify integration. Features that do not exist (blocking queues, consumer groups, replication) are stated as limitations, not documented as features.

## 7. Metadata coverage

107 HTML pages built. `seo-audit --strict` (part of `npm run build`): **0 errors, 0 warnings**. Every indexable page has exactly one H1, a unique title, a unique 140–160-character description, a canonical URL equal to its own address, Open Graph title, description and image, and `twitter:card`. No images lack alt text.

## 8. Sitemap

`/sitemap.xml`: 97 canonical HTTPS URLs (docs, homepage, landing page, blog index and 30 posts). Excluded: `/search/`, tag, author and pagination pages. `lastmod` comes from git commit dates (no invented dates); `changefreq` and `priority` were removed because search engines ignore them.

## 9. robots.txt

Groups for search engines, AI search and answer crawlers, and AI training crawlers (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, Amazonbot, Bytespider, CCBot, meta-externalagent), all allowed except `/search/`. To opt out of AI training without affecting search, change that one group to `Disallow: /`. Sitemap declared. `llms.txt` (already present) was updated and linked from every page.

## 10. Structured data

| Pages | JSON-LD |
| --- | --- |
| Every page | Organization, WebSite |
| Docs pages | BreadcrumbList (Docusaurus), TechArticle with genuine `dateModified` (from the git-based "Last updated" date) |
| Blog posts | BlogPosting (Docusaurus) |
| Blog index | Blog (Docusaurus) |
| `/` and `/redis-alternative/` | SoftwareApplication (free offer, Apache-2.0, no ratings) |

FAQPage markup was not added: Google limits FAQ rich results to authoritative government and health sites, so it would not change results. Validate with Google's Rich Results Test and the Schema.org validator after deployment (not done here: they need the public URL).

## 11. Internal linking

Homepage → features, guides, blog, landing page. Navbar and footer: Blog, Redis alternative, Migrate from Redis. Every article links to the relevant docs pages, related articles, the installation guide or getting-started, and GitHub; the Redis-themed ones link the landing page. Section indexes now list every page in their section.

## 12. Performance

- Navbar logo 170 KB → 2.7 KB, with explicit width and height (less CLS, smaller LCP candidate).
- No web fonts are loaded (system font stack), so there is no font-loading delay.
- The site is statically rendered by Docusaurus; no client-only content.
- Not measured: Core Web Vitals (needs Lighthouse/PageSpeed on the deployed site or CrUX field data). `og-image.png` (207 KB) is only fetched by link-preview crawlers.

## 13. Build and validation

`npm run build`: success; `check-site`: 59 legacy routes present with canonical URLs, descriptions and sitemap entries; `seo-audit --strict`: 0 errors, 0 warnings; `check:examples`: 36/36; `render-keywords`: 115 keywords, 66 target pages, all exist. `onBrokenLinks` and `onBrokenAnchors` are `throw`, so the build also proves there are no broken internal links.

## 14. Remaining issues

- `lastmod` and TechArticle `dateModified` reflect the last **commit**: pages edited in this change show their previous commit date, and new pages have none, until they are committed.
- Search Console and Bing Webmaster Tools: verification needs site-owner tokens (a meta tag or DNS record); not done.
- Long-tail keywords: 49, not 100+.
- JSON paths with bracket syntax (`$.items[0]`) are silently treated as a literal key named `items[0]`. Documented now; an engine change (reject or support brackets) is a product decision.
- Third-party facts in the Redis-alternatives article (licences, project status) were written from knowledge, not re-verified online; recheck them before publishing.
- Blog author is "SSDiskDB maintainers" (`blog/authors.yml`); change it if you want a named author.

## 15. Recommended next steps

1. Commit, deploy, then submit `sitemap.xml` in Google Search Console and Bing Webmaster Tools.
2. Run Lighthouse on `/`, `/redis-alternative/` and one article; validate structured data.
3. Pull real query data from Search Console after 4–6 weeks and re-prioritise the keyword database.
4. Run `npm run check:examples` in CI after building the SDK, so articles cannot drift from the API.
