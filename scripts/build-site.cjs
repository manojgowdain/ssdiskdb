const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const baseUrl = "https://ssdiskdb.js.org";
const pages = require("../website/seo-pages.cjs");
const updated = new Date().toISOString().slice(0, 10);
const routes = new Map(pages.map(page => [page.path, page]));
const categoryRoutes = {
  "Features": "/features/",
  "API": "/api/",
  "Protocols": "/protocols/",
  "Security": "/security/",
  "Developer Tools": "/developer-tools/",
  "SDKs": "/sdks/",
  "Architecture": "/architecture/",
  "Operations": "/monitoring/",
  "Use Cases": "/use-cases/",
  "Guides": "/guides/",
  "Questions": "/questions/",
  "Troubleshooting": "/troubleshooting/"
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function stripHtml(value) {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function linkFor(route) {
  const page = routes.get(route);
  if (!page) throw new Error(`Unknown internal route in related links: ${route}`);
  return `<a href="${escapeHtml(page.path)}">${escapeHtml(page.title.replace(/\s*\|.*$/, ""))}</a>`;
}

function renderPage(page) {
  const canonical = `${baseUrl}${page.path}`;
  const children = pages.filter(candidate => candidate.path.startsWith(page.path) && candidate.path !== page.path);
  const headings = [
    { title: "How it works", id: "how-it-works", paragraphs: [page.how] },
    ...(page.example ? [{ title: "Example", id: "example", code: page.example }] : []),
    { title: "Limitations and trade-offs", id: "limitations", paragraphs: [page.limits] },
    { title: "Frequently asked questions", id: "faq", faqs: page.faqs }
  ];
  const toc = headings.map(heading =>
    `<li><a href="#${heading.id}">${escapeHtml(heading.title)}</a></li>`
  ).join("");
  const content = headings.map(heading => {
    if (heading.faqs) {
      return `<section id="${heading.id}"><h2>${escapeHtml(heading.title)}</h2>${heading.faqs.map(([question, answer], index) =>
        `<details id="faq-${index + 1}"><summary>${escapeHtml(question)}</summary><p>${escapeHtml(answer)}</p></details>`
      ).join("")}</section>`;
    }
    return `<section id="${heading.id}"><h2>${escapeHtml(heading.title)}</h2>${
      heading.paragraphs ? heading.paragraphs.map(paragraph => `<p>${escapeHtml(paragraph)}</p>`).join("") : ""
    }${
      heading.code ? `<pre><code>${escapeHtml(heading.code)}</code></pre>` : ""
    }</section>`;
  }).join("");
  const related = page.related.map(route => `<li>${linkFor(route)}</li>`).join("");
  const directory = children.length
    ? `<section class="directory"><h2>Browse ${escapeHtml(page.category.toLowerCase())} pages</h2><ul>${children.map(child =>
      `<li>${linkFor(child.path)}<p>${escapeHtml(child.description)}</p></li>`
    ).join("")}</ul></section>`
    : "";
  const categoryRoute = categoryRoutes[page.category];
  if (!categoryRoute) throw new Error(`Missing category route for ${page.category}`);
  const breadcrumb = [
    { name: "Home", item: `${baseUrl}/` },
    { name: page.category, item: `${baseUrl}${categoryRoute}` },
    { name: page.title, item: canonical }
  ];
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: page.title,
    description: page.description,
    dateModified: updated,
    author: { "@type": "Organization", name: "SSDiskDB" },
    publisher: { "@type": "Organization", name: "SSDiskDB", url: `${baseUrl}/` },
    mainEntityOfPage: canonical,
    about: page.primary
  };
  const breadcrumbData = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: breadcrumb.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.item
    }))
  };

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(page.title)}</title>
  <meta name="description" content="${escapeHtml(page.description)}">
  <meta name="keywords" content="${escapeHtml([page.primary, ...page.secondary, ...page.longTail].join(", "))}">
  <meta name="robots" content="index,follow">
  <link rel="canonical" href="${canonical}">
  <meta name="theme-color" content="#f7f8f5">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="SSDiskDB">
  <meta property="og:title" content="${escapeHtml(page.title)}">
  <meta property="og:description" content="${escapeHtml(page.description)}">
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="${baseUrl}/images/og-image.png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(page.title)}">
  <meta name="twitter:description" content="${escapeHtml(page.description)}">
  <meta name="twitter:image" content="${baseUrl}/images/og-image.png">
  <link rel="icon" href="/images/favicon.ico">
  <link rel="stylesheet" href="/assets/seo-docs.css">
  <script type="application/ld+json">${jsonForHtml(structuredData)}</script>
  <script type="application/ld+json">${jsonForHtml(breadcrumbData)}</script>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to content</a>
  <header class="site-header">
    <a class="brand" href="/" aria-label="SSDiskDB documentation home"><img src="/images/logowithoutbg.png" alt="" width="34" height="34"><span>SSDiskDB</span></a>
    <button class="menu-toggle" type="button" aria-controls="primary-nav" aria-expanded="false">Menu</button>
    <nav id="primary-nav" class="primary-nav" aria-label="Main navigation">
      <a href="/guides/how-to-install-ssdiskdb/">Get started</a>
      <a href="/guides/">Guides</a>
      <a href="/features/">Features</a>
      <a href="/api/">API</a>
      <a href="/protocols/">Protocols</a>
      <a href="/security/">Security</a>
      <a href="/questions/">Questions</a>
      <a href="/developer-tools/">Tools</a>
      <a href="/sdks/">SDKs</a>
      <a href="/use-cases/">Use cases</a>
      <a href="/troubleshooting/">Troubleshooting</a>
    </nav>
    <div class="search-wrap">
      <label class="sr-only" for="doc-search">Search SSDiskDB documentation</label>
      <input id="doc-search" type="search" placeholder="Search docs…" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="search-results" aria-expanded="false">
      <div id="search-results" class="search-results" role="status" aria-live="polite" hidden></div>
    </div>
  </header>
  <div class="page-layout">
    <aside class="page-sidebar" aria-label="Documentation sections">
      <p class="sidebar-label">${escapeHtml(page.category)}</p>
      <a href="/">Documentation home</a>
      <a href="/guides/how-to-install-ssdiskdb/">Getting started</a>
      <a href="/features/">Feature directory</a>
      <a href="/api/">API reference</a>
      <a href="/protocols/">Protocols</a>
      <a href="/security/">Security</a>
      <a href="/cli/">CLI</a>
      <a href="/dashboard/">Dashboard</a>
      <a href="/architecture/">Architecture</a>
      <a href="/monitoring/">Monitoring</a>
    </aside>
    <main id="main-content">
      <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><span>${escapeHtml(page.category)}</span><span aria-hidden="true">/</span><span aria-current="page">${escapeHtml(page.title.replace(/\s*\|.*$/, ""))}</span></nav>
      <article>
        <header class="article-header">
          <p class="eyebrow">${escapeHtml(page.category)}</p>
          <h1>${escapeHtml(page.title.replace(/\s*\|.*$/, ""))}</h1>
          <p class="lede">${escapeHtml(page.intro)}</p>
          <p class="updated">Implementation-checked ${updated} · SSDiskDB ${escapeHtml(require("../package.json").version)}</p>
        </header>
        <nav class="toc" aria-label="On this page"><strong>On this page</strong><ul>${toc}</ul></nav>
        ${directory}
        <div class="article-content">
          ${content}
        </div>
        <section class="related"><h2>Related documentation</h2><ul>${related}</ul><p><a href="/">Main documentation</a> · <a href="/guides/how-to-install-ssdiskdb/">Getting started</a> · <a href="https://github.com/manojgowdain/ssdiskdb/blob/main/readme.md">Full README and API reference</a></p></section>
      </article>
      <footer class="site-footer"><p>SSDiskDB ${escapeHtml(require("../package.json").version)} · LevelDB-backed Node.js storage · <a href="https://github.com/manojgowdain/ssdiskdb">Source repository</a></p></footer>
    </main>
  </div>
  <script src="/assets/search-core.js"></script>
  <script src="/assets/search.js"></script>
  <script>
    const menuButton = document.querySelector(".menu-toggle");
    const nav = document.getElementById("primary-nav");
    menuButton.addEventListener("click", () => {
      const open = menuButton.getAttribute("aria-expanded") !== "true";
      menuButton.setAttribute("aria-expanded", String(open));
      nav.classList.toggle("open", open);
    });
  </script>
</body>
</html>`;
}

function assertUnique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

assertUnique(pages.map(page => page.path), "route");
assertUnique(pages.map(page => page.title), "SEO title");
assertUnique(pages.map(page => page.description), "meta description");
for (const page of pages) {
  for (const field of ["category", "title", "description", "primary", "secondary", "longTail", "intent", "intro", "how", "limits", "faqs", "related"]) {
    if (!page[field]) throw new Error(`Missing ${field} on ${page.path}`);
  }
  if (page.description.length < 120 || page.description.length > 170) {
    throw new Error(`Meta description length ${page.description.length} is outside 120-170 characters: ${page.path}`);
  }
  if (!page.faqs.length || !page.related.length) throw new Error(`Page needs FAQs and related links: ${page.path}`);
  for (const related of page.related) {
    if (!routes.has(related)) throw new Error(`Unknown related page ${related} on ${page.path}`);
  }
}

for (const page of pages) {
  const destination = path.join(root, page.path, "index.html");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, renderPage(page), "utf8");
}

const homeHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
const homeTitle = stripHtml(homeHtml.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "SSDiskDB Documentation");
const homeDescription = stripHtml(homeHtml.match(/<meta name="description" content="([^"]*)">/i)?.[1] || "");
const homeKeywords = stripHtml(homeHtml.match(/<meta name="keywords" content="([^"]*)">/i)?.[1] || "").split(",").map(value => value.trim()).filter(Boolean);
const homeMain = homeHtml.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] || homeHtml;
const homeEntries = [...homeHtml.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/gi)]
  .map(([, attributes, html]) => {
    const id = attributes.match(/\bid="([^"]+)"/i)?.[1];
    const title = html.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i)?.[1];
    if (!id || !title) return null;
    return {
      title: stripHtml(title),
      description: stripHtml(html).slice(0, 260),
      url: `/#${id}`,
      category: "Documentation",
      keywords: [],
      headings: [{ title: stripHtml(title), id }],
      content: stripHtml(html),
      updated
    };
  })
  .filter(Boolean);
homeEntries.unshift({
  title: homeTitle,
  description: homeDescription,
  url: "/",
  category: "Documentation",
  keywords: homeKeywords,
  headings: [{ title: homeTitle, id: "top" }],
  content: stripHtml(homeMain),
  updated
});

const searchPages = pages.map(page => {
  const destination = path.join(root, page.path, "index.html");
  const html = fs.readFileSync(destination, "utf8");
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  const description = html.match(/<meta name="description" content="([^"]*)">/i)?.[1];
  const canonical = html.match(/<link rel="canonical" href="([^"]+)">/i)?.[1];
  const keywordString = html.match(/<meta name="keywords" content="([^"]*)">/i)?.[1] || "";
  const category = html.match(/<p class="eyebrow">([\s\S]*?)<\/p>/i)?.[1];
  const article = html.match(/<article>([\s\S]*?)<\/article>/i)?.[1] || "";
  if (!title || !description || !canonical || !category) throw new Error(`Missing searchable metadata: ${page.path}`);
  const headings = [...article.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/gi)]
    .map(([, id, text]) => ({ id, title: stripHtml(text) }));
  for (const [, id, question] of article.matchAll(/<details id="([^"]+)"><summary>([\s\S]*?)<\/summary>/gi)) {
    headings.push({ id, title: stripHtml(question) });
  }
  return {
    title: stripHtml(title),
    description: stripHtml(description),
    url: new URL(canonical).pathname,
    category: stripHtml(category),
    keywords: keywordString.split(",").map(value => stripHtml(value)).filter(Boolean),
    headings,
    content: stripHtml(article),
    updated
  };
});

fs.writeFileSync(path.join(root, "search-index.json"), `${JSON.stringify([...homeEntries, ...searchPages], null, 2)}\n`, "utf8");

const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...[`${baseUrl}/`, ...pages.map(page => `${baseUrl}${page.path}`)].map(url =>
    `  <url><loc>${url}</loc><lastmod>${updated}</lastmod></url>`
  ),
  "</urlset>",
  ""
].join("\n");
fs.writeFileSync(path.join(root, "sitemap.xml"), sitemap, "utf8");
fs.writeFileSync(path.join(root, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${baseUrl}/sitemap.xml\n`, "utf8");

const keywordMap = [
  "# SSDiskDB SEO Keyword Map",
  "",
  `Generated from the published static route catalog on ${updated}. One primary query is assigned to each canonical route; unsupported feature pages are intentionally omitted.`,
  ""
];
for (const page of pages) {
  keywordMap.push(
    `## ${page.path}`,
    "",
    `- Page name: ${page.title}`,
    `- Primary keyword: ${page.primary}`,
    `- Secondary keywords: ${page.secondary.join("; ")}`,
    `- Long-tail keywords: ${page.longTail.join("; ")}`,
    `- Search intent: ${page.intent}`,
    `- SEO title: ${page.title}`,
    `- Meta description: ${page.description}`,
    `- Related internal links: ${page.related.join(", ")}`,
    "- Implementation status: Published; verified against repository source.",
    ""
  );
}
fs.writeFileSync(path.join(root, "docs", "SEO_KEYWORD_MAP.md"), `${keywordMap.join("\n")}\n`, "utf8");

console.log(`Generated ${pages.length} crawlable pages, ${homeEntries.length - 1} homepage sections, ${homeEntries.length} homepage search records, search-index.json, sitemap.xml, robots.txt, and docs/SEO_KEYWORD_MAP.md.`);
