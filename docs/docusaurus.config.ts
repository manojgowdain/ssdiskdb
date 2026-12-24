import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";
import { themes as prismThemes } from "prism-react-renderer";
import structuredData from "./plugins/structured-data.mjs";

const repository = "https://github.com/manojgowdain/ssdiskdb";
const origin = "https://ssdiskdb.js.org";

// Site-wide schema.org data: who publishes the site, and the site itself.
const organization = {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": `${origin}/#organization`,
  name: "SSDiskDB",
  url: `${origin}/`,
  logo: `${origin}/images/android-chrome-512x512.png`,
  sameAs: [repository, "https://www.npmjs.com/package/@manojgowdain/ssdiskdb", "https://jsr.io/@manojgowdain/ssdiskdb"],
};
const website = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  "@id": `${origin}/#website`,
  name: "SSDiskDB",
  alternateName: "SSDiskDB documentation",
  url: `${origin}/`,
  description: "Documentation and articles for SSDiskDB, a disk-first key-value database built on LevelDB with intelligent caching and Redis-compatible connectivity.",
  publisher: { "@id": `${origin}/#organization` },
  inLanguage: "en",
};

const config: Config = {
  title: "SSDiskDB",
  tagline: "Persistent Storage. Intelligent Caching.",
  favicon: "images/favicon.ico",
  url: "https://ssdiskdb.js.org",
  baseUrl: "/",
  // Every legacy page lived at /<path>/index.html; keep those URLs.
  trailingSlash: true,
  organizationName: "manojgowdain",
  projectName: "ssdiskdb",

  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",
  onDuplicateRoutes: "throw",
  markdown: {
    // .md files are CommonMark (no JSX), .mdx files are MDX.
    format: "detect",
    hooks: { onBrokenMarkdownLinks: "throw" },
  },

  i18n: { defaultLocale: "en", locales: ["en"] },

  presets: [
    [
      "classic",
      {
        docs: {
          path: "content",
          routeBasePath: "/",
          sidebarPath: "./sidebars.ts",
          editUrl: `${repository}/edit/main/docs/`,
          breadcrumbs: true,
          // Git-based "Last updated" dates: shown on pages, used for sitemap
          // lastmod and TechArticle dateModified.
          showLastUpdateTime: true,
        },
        blog: {
          path: "blog",
          routeBasePath: "blog",
          blogTitle: "SSDiskDB Blog: Disk Caching and Node.js Storage",
          blogDescription: "Technical articles about SSDiskDB: persistent disk-based caching for Node.js, TTLs, sorted sets, backups, transactions and moving from Redis, with tested code.",
          blogSidebarTitle: "All articles",
          blogSidebarCount: "ALL",
          postsPerPage: "ALL",
          archiveBasePath: null,
          showReadingTime: true,
          authorsMapPath: "authors.yml",
          tags: "tags.yml",
          onInlineTags: "throw",
          onInlineAuthors: "throw",
          onUntruncatedBlogPosts: "throw",
          editUrl: `${repository}/edit/main/docs/`,
          feedOptions: {
            type: ["rss", "atom"],
            title: "SSDiskDB Blog",
            description: "Technical articles about SSDiskDB and disk-based caching, with examples in Node.js, Python, Go, Redis clients and curl.",
            copyright: "SSDiskDB contributors, Apache-2.0",
          },
        },
        theme: { customCss: "./src/css/custom.css" },
        sitemap: {
          filename: "sitemap.xml",
          lastmod: "date",
          changefreq: null,
          priority: null,
          // Internal search results and thin listing pages are not landing pages.
          ignorePatterns: ["/search/**", "/blog/tags/**", "/blog/page/**", "/blog/archive/**", "/blog/authors/**"],
        },
      } satisfies Preset.Options,
    ],
  ],

  themes: [
    [
      "@easyops-cn/docusaurus-search-local",
      {
        hashed: true,
        indexBlog: true,
        blogRouteBasePath: "/blog",
        blogDir: "blog",
        docsRouteBasePath: "/",
        docsDir: "content",
        indexPages: true,
        highlightSearchTermsOnTargetPage: true,
        explicitSearchResultPath: true,
      },
    ],
  ],

  plugins: [structuredData],

  headTags: [
    { tagName: "script", attributes: { type: "application/ld+json" }, innerHTML: JSON.stringify(organization) },
    { tagName: "script", attributes: { type: "application/ld+json" }, innerHTML: JSON.stringify(website) },
    { tagName: "link", attributes: { rel: "alternate", type: "text/plain", href: "/llms.txt", title: "SSDiskDB summary for language models" } },
    { tagName: "link", attributes: { rel: "apple-touch-icon", sizes: "180x180", href: "/images/apple-touch-icon.png" } },
    { tagName: "link", attributes: { rel: "manifest", href: "/images/site.webmanifest" } },
  ],

  themeConfig: {
    image: "images/og-image.png",
    metadata: [
      { name: "theme-color", content: "#f7f8f5" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    colorMode: { respectPrefersColorScheme: true },
    // Remove when the 1.0 packages are published.
    announcementBar: {
      id: "ssdiskdb-1-0-preview",
      content: 'SSDiskDB 1.0, with a Rust engine, is in <a href="/ssdiskdb-1-0/">preview</a>. The npm package is now 1.0, a client only. For the 0.5 server or a database inside your app, install @manojgowdain/ssdiskdb@0.5.',
      isCloseable: true,
    },
    navbar: {
      title: "SSDiskDB",
      logo: { alt: "SSDiskDB logo", src: "images/logo-64.png", width: 32, height: 32 },
      items: [
        {
          type: "dropdown",
          label: "Get started",
          position: "left",
          to: "/guides/how-to-install-ssdiskdb/",
          items: [
            { to: "/guides/how-to-install-ssdiskdb/", label: "Install the server" },
            { to: "/guides/install-1-0/", label: "Try 1.0 (Rust preview)" },
            { to: "/nodejs/", label: "Node.js" },
            { to: "/python/", label: "Python" },
            { to: "/go/", label: "Go" },
            { to: "/bun/", label: "Bun" },
            { to: "/deno/", label: "Deno" },
            { to: "/rest-api/", label: "Any language (HTTP)" },
            { to: "/resp/", label: "Redis libraries" },
          ],
        },
        { to: "/guides/", label: "Guides", position: "left", activeBaseRegex: "^/guides/" },
        { to: "/features/", label: "Features", position: "left", activeBaseRegex: "^/features/" },
        { to: "/api/", label: "API", position: "left" },
        { to: "/reference/", label: "Reference", position: "left" },
        { to: "/blog/", label: "Blog", position: "left" },
        { to: "/ai/", label: "For AI agents", position: "right" },
        {
          type: "dropdown",
          label: "Packages",
          position: "right",
          items: [
            { href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb", label: "npm (Node.js)" },
            { href: "https://pypi.org/project/ssdiskdb/", label: "PyPI (Python)" },
            { href: "https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go", label: "pkg.go.dev (Go)" },
            { href: "https://jsr.io/@manojgowdain/ssdiskdb", label: "JSR (Deno)" },
          ],
        },
        { href: repository, label: "GitHub", position: "right" },
      ],
    },
    footer: {
      style: "dark",
      links: [
        {
          title: "Learn",
          items: [
            { label: "Get started", to: "/guides/how-to-install-ssdiskdb/" },
            { label: "SSDiskDB 1.0", to: "/ssdiskdb-1-0/" },
            { label: "Benchmarks", to: "/architecture/benchmarks/" },
            { label: "Guides", to: "/guides/" },
            { label: "Security", to: "/security/" },
            { label: "Reference", to: "/reference/" },
            { label: "For AI agents", to: "/ai/" },
            { label: "Questions", to: "/questions/" },
            { label: "Blog", to: "/blog/" },
            { label: "Redis alternative", to: "/redis-alternative/" },
            { label: "Migrate from Redis", to: "/guides/migrate-from-redis/" },
          ],
        },
        {
          title: "Interfaces",
          items: [
            { label: "API reference", to: "/api/" },
            { label: "HTTP API", to: "/rest-api/" },
            { label: "gRPC", to: "/grpc/" },
            { label: "Redis protocol", to: "/resp/" },
            { label: "Python and Go", to: "/sdks/" },
            { label: "CLI", to: "/cli/" },
            { label: "Dashboard", to: "/dashboard/" },
          ],
        },
        {
          title: "Project",
          items: [
            { label: "npm package", href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb" },
            { label: "PyPI package", href: "https://pypi.org/project/ssdiskdb/" },
            { label: "Go module", href: "https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go" },
            { label: "JSR package", href: "https://jsr.io/@manojgowdain/ssdiskdb" },
            { label: "Source and issues", href: repository },
            { label: "Blog: SSD/NVMe caching", href: "https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching" },
            { label: "About the developer", to: "/developer/" },
            { label: "Apache-2.0 license", href: `${repository}/blob/main/LICENSE` },
          ],
        },
      ],
      copyright: `SSDiskDB documentation. Feature status reflects the repository implementation, not a compatibility certification. Licensed under Apache-2.0.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ["bash", "protobuf", "yaml", "json"],
    },
    tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
  } satisfies Preset.ThemeConfig,
};

export default config;
