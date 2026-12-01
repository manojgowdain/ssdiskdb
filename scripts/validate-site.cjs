const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { searchDocuments } = require("../assets/search-core.js");
const { validateSearchQueries } = require("../tests/seo-search-cases.cjs");

const root = path.resolve(__dirname, "..");
const baseUrl = "https://ssdiskdb.js.org";

function routeFile(pathname) {
  const decoded = decodeURIComponent(pathname);
  const target = path.resolve(root, `.${decoded}`);
  assert.ok(target === root || target.startsWith(`${root}${path.sep}`), `Path escapes site root: ${pathname}`);
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return path.join(target, "index.html");
  if (!path.extname(target) && fs.existsSync(`${target}${path.sep}index.html`)) return path.join(target, "index.html");
  return target;
}

function parseSitemap(xml) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<urlset\b[^>]*>[\s\S]*<\/urlset>\s*$/);
  const stack = [];
  const tags = xml.match(/<\/?[A-Za-z][^>]*>/g) || [];
  for (const tag of tags) {
    const closing = /^<\//.test(tag);
    const name = tag.match(/^<\/?([A-Za-z]+)/)[1];
    if (closing) assert.equal(stack.pop(), name, `Mismatched sitemap closing tag ${name}`);
    else if (!/\/>$/.test(tag)) stack.push(name);
  }
  assert.deepEqual(stack, [], "Sitemap XML tags must be balanced");
  const entries = [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>\s*<\/url>/g)]
    .map(([, loc, lastmod]) => ({ loc, lastmod }));
  assert.ok(entries.length > 0, "Sitemap must contain at least one URL");
  assert.equal((xml.match(/<url>/g) || []).length, entries.length, "Every sitemap URL must have loc and lastmod");
  return entries;
}

function validateHtml(file, expectedCanonical) {
  const html = fs.readFileSync(file, "utf8");
  const titles = [...html.matchAll(/<title>([\s\S]*?)<\/title>/gi)].map(match => match[1]);
  const descriptions = [...html.matchAll(/<meta name="description" content="([^"]*)">/gi)].map(match => match[1]);
  const canonicals = [...html.matchAll(/<link rel="canonical" href="([^"]+)">/gi)].map(match => match[1]);
  assert.equal(titles.length, 1, `${file} must have exactly one title`);
  assert.equal(descriptions.length, 1, `${file} must have exactly one meta description`);
  assert.equal(canonicals.length, 1, `${file} must have exactly one canonical`);
  assert.ok(descriptions[0].length >= 120 && descriptions[0].length <= 170, `${file} description length must be 120-170`);
  assert.equal((html.match(/<h1\b/gi) || []).length, 1, `${file} must have exactly one H1`);
  assert.equal(canonicals[0], expectedCanonical, `${file} canonical must match sitemap URL`);
  assert.match(html, /<meta name="robots" content="index,follow">/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /name="twitter:card"/);
  return html;
}

async function validateSite() {
  const sitemapXml = fs.readFileSync(path.join(root, "sitemap.xml"), "utf8");
  const entries = parseSitemap(sitemapXml);
  const sitemapUrls = entries.map(entry => entry.loc);
  assert.equal(new Set(sitemapUrls).size, sitemapUrls.length, "Sitemap URLs must be unique");
  assert.ok(sitemapUrls.every(url => url.startsWith(`${baseUrl}/`) && !url.includes("#")), "Sitemap URLs must be canonical HTTPS pages without fragments");
  assert.ok(entries.every(entry => /^\d{4}-\d{2}-\d{2}$/.test(entry.lastmod)), "Sitemap lastmod values must be ISO dates");

  const pageFiles = sitemapUrls.map(url => {
    const parsed = new URL(url);
    return { url, pathname: parsed.pathname, file: routeFile(parsed.pathname) };
  });
  const titleValues = new Set();
  const descriptionValues = new Set();
  const canonicalValues = new Set();
  for (const page of pageFiles) {
    assert.ok(fs.existsSync(page.file), `Published route must have a static file: ${page.pathname}`);
    const html = validateHtml(page.file, page.url);
    const title = html.match(/<title>([\s\S]*?)<\/title>/i)[1];
    const description = html.match(/<meta name="description" content="([^"]*)">/i)[1];
    const canonical = html.match(/<link rel="canonical" href="([^"]+)">/i)[1];
    assert.ok(!titleValues.has(title), `Duplicate SEO title: ${title}`);
    assert.ok(!descriptionValues.has(description), `Duplicate meta description: ${description}`);
    assert.ok(!canonicalValues.has(canonical), `Duplicate canonical URL: ${canonical}`);
    titleValues.add(title);
    descriptionValues.add(description);
    canonicalValues.add(canonical);
  }

  const searchIndex = JSON.parse(fs.readFileSync(path.join(root, "search-index.json"), "utf8"));
  const publishedSearchUrls = new Set(searchIndex.map(entry => entry.url));
  for (const page of pageFiles) {
    assert.ok(publishedSearchUrls.has(page.pathname), `Search index is missing ${page.pathname}`);
  }
  validateSearchQueries(searchIndex, searchDocuments);

  const localLinks = new Set();
  for (const page of pageFiles) {
    const html = fs.readFileSync(page.file, "utf8");
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id));
    for (const [, href] of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
      if (!href.startsWith("/") && !href.startsWith("#")) continue;
      const targetUrl = new URL(href, `${baseUrl}${page.pathname}`);
      const targetPath = targetUrl.pathname;
      const targetFile = routeFile(targetPath);
      assert.ok(fs.existsSync(targetFile), `Broken internal link ${href} in ${page.pathname}`);
      if (targetUrl.hash && targetPath === page.pathname) {
        assert.ok(ids.has(decodeURIComponent(targetUrl.hash.slice(1))), `Broken anchor ${href} in ${page.pathname}`);
      }
      localLinks.add(targetPath);
    }
  }

  const server = http.createServer((request, response) => {
    try {
      const pathname = new URL(request.url, "http://127.0.0.1").pathname;
      const file = routeFile(pathname);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        response.writeHead(404);
        response.end("Not found");
        return;
      }
      const contentType = file.endsWith(".json") ? "application/json; charset=utf-8"
        : file.endsWith(".xml") ? "application/xml; charset=utf-8"
          : file.endsWith(".css") ? "text/css; charset=utf-8"
            : file.endsWith(".js") ? "text/javascript; charset=utf-8"
              : file.endsWith(".txt") ? "text/plain; charset=utf-8"
                : "text/html; charset=utf-8";
      response.writeHead(200, { "Content-Type": contentType });
      fs.createReadStream(file).pipe(response);
    } catch {
      response.writeHead(400);
      response.end("Invalid path");
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    const localBase = `http://127.0.0.1:${address.port}`;
    for (const page of pageFiles) {
      const response = await fetch(`${localBase}${page.pathname}`);
      assert.equal(response.status, 200, `${page.pathname} must return HTTP 200`);
    }
    for (const pathname of localLinks) {
      const response = await fetch(`${localBase}${pathname}`);
      assert.equal(response.status, 200, `${pathname} internal asset or route must return HTTP 200`);
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  const robots = fs.readFileSync(path.join(root, "robots.txt"), "utf8");
  assert.match(robots, new RegExp(`^Sitemap: ${baseUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/sitemap\\.xml$`, "m"));
  console.log(`Validated ${pageFiles.length} sitemap routes, ${searchIndex.length} search entries, SEO metadata, links, sitemap XML, and local HTTP 200 responses.`);
}

if (require.main === module) {
  validateSite().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { validateSite };
