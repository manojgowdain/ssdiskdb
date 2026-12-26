# Phase 19: Two websites (16 steps)

> Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Asked for by the user on 2026-12-26. 19.1–19.9 can run before the 1.0.0 tag;
> 19.10–19.15 are in `docs/` on `main` and are published with the release (19.16).

| Site | Repository | Holds |
|---|---|---|
| `ssdiskdb.manojgowda.in` | `ssdiskdb/website` (new, public) | Overview, features, SSDiskDB vs Redis, architecture, performance, languages, blog, roadmap, community, and the **complete** docs under `/docs/`: server, CLI, dashboard, every protocol and every language, JavaScript included (user, 2026-12-26) |
| `ssdiskdb.js.org` | this one, `docs/` (stays here, same domain) | JavaScript only: npm and JSR, Node.js, Bun, Deno, browser, client API, frameworks, 0.5 → 1.0, 0.5 embedded database |

**Generators:** `docs/website.mjs` maps old js.org URLs to the website. The website's API pages, benchmark page
and Python and Go examples are written and checked from this repository, in a clone of `ssdiskdb/website`
next to it or in `SSDISKDB_WEBSITE`.

**Website source:** `D:\ssdiskdb-website` on the home PC, or clone `ssdiskdb/website`. A push to `main` publishes it.

**Must not move:** `ssdiskdb.js.org/install.sh`, `/install.ps1` and `/docker-install.sh`.
Until `v1.0.0` is tagged, the website calls 1.0 a preview.

## A. Repository

- [x] **19.1 Create `ssdiskdb/website`.** Public, in the GitHub organization `ssdiskdb`.
  **Check:** `git ls-remote https://github.com/ssdiskdb/website.git` answers without signing in.
- [x] **19.2 Scaffold.** Docusaurus with the SSDiskDB logo and colours, licence, README,
  `CNAME`, and a workflow that builds each pull request and deploys `main` to Pages.
  **Check:** `npm run build` passes with broken links set to fail.

## B. Website

- [x] **19.3 Home page.** What it is, why, one install command, one example, links to the docs.
  **Check:** seen in Chrome, light and dark, phone and desktop width.
- [x] **19.4 Product pages.** Features, SSDiskDB vs Redis, architecture, performance, languages, install.
  **Check:** the numbers match `benchmarks/results-2.json`; the build passes.
- [x] **19.5 Roadmap and community.** Roadmap from phases 15–18; issues, contributing, contact.
  **Check:** the build passes; every external link answers.

## C. Publish

- [x] **19.6 GitHub Pages.** Source: GitHub Actions; custom domain `ssdiskdb.manojgowda.in`.
  **Check:** the deploy workflow is green.
- [x] **19.7 DNS in Cloudflare.** `CNAME ssdiskdb → ssdiskdb.github.io` (DNS only), and the
  `TXT` record GitHub gives to verify the domain. No other record is changed.
  **Check:** `nslookup ssdiskdb.manojgowda.in 8.8.8.8` resolves; GitHub shows the domain as verified.
- [x] **19.8 HTTPS.** Enforce HTTPS once the certificate is issued.
  **Check:** `https://ssdiskdb.manojgowda.in/` answers 200 and `http://` redirects to it.

## D. General docs and blog

- [x] **19.9 Copy the blog and general docs.** Blog to `/blog/`, general docs to `/docs/`,
  each with its own canonical URL, sitemap and search.
  **Check:** the build passes; every general page of js.org has a counterpart in a written URL map.

## E. ssdiskdb.js.org, JavaScript only

- [x] **19.10 Structure.** New sidebar, menu and home page; non-JS pages leave `docs/content`.
  **Check:** `cd docs && npm run build`.
- [x] **19.11 Install, runtimes and examples.** npm, JSR, Node.js, Bun, Deno, browser; JavaScript and TypeScript.
  **Check:** `npm run check:examples`.
- [x] **19.12 Client API reference.** Generated, with JavaScript and TypeScript only.
  **Check:** every public method of `node-sdk` has an entry.
- [x] **19.13 Frameworks.** Express, Fastify, Next.js, NestJS, Hono.
  **Check:** each example runs against a real engine.
- [x] **19.14 Migration and legacy.** 0.5 → 1.0 for JavaScript; the 0.5 embedded database.
  **Check:** the 0.5 examples run with `@manojgowdain/ssdiskdb@0.5`.
- [x] **19.15 Redirects, links and tests.** Small redirect pages for moved URLs; READMEs, package
  metadata, CLI and dashboard links; `check-site.mjs` and `playwright/`.
  **Check:** every old URL gives a page or a redirect that answers; the installers are still served;
  `cd playwright && npm test`.

## F. Release

- [ ] **19.16 Publish js.org with 1.0.0.** After 14.8 and 14.7: the user runs "Deploy docs";
  the website changes "preview" to "released".
  js.org part done 2026-12-27, before the tag (user); "released" on the website is left.
  **Check:** both sites answer, and a sample of old URLs reaches the new pages.
