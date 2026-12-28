import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";
import { themes as prismThemes } from "prism-react-renderer";
import movedPages from "./plugins/moved-pages.mjs";
import structuredData from "./plugins/structured-data.mjs";
import { WEBSITE } from "./website.mjs";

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
  alternateName: "SSDiskDB for JavaScript",
  url: `${origin}/`,
  description: "JavaScript and TypeScript documentation for SSDiskDB: install, examples, frameworks and the client API.",
  publisher: { "@id": `${origin}/#organization` },
  inLanguage: "en",
};

const config: Config = {
  title: "SSDiskDB",
  tagline: "The JavaScript and TypeScript client.",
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
    mermaid: true,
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
        blog: false, // the blog is on the website
        theme: { customCss: "./src/css/custom.css" },
        sitemap: {
          filename: "sitemap.xml",
          lastmod: "date",
          changefreq: null,
          priority: null,
          ignorePatterns: ["/search/**"],
        },
      } satisfies Preset.Options,
    ],
  ],

  themes: [
    "@docusaurus/theme-mermaid",
    [
      "@easyops-cn/docusaurus-search-local",
      {
        hashed: true,
        indexBlog: false,
        docsRouteBasePath: "/",
        docsDir: "content",
        indexPages: true,
        highlightSearchTermsOnTargetPage: true,
        explicitSearchResultPath: true,
      },
    ],
  ],

  plugins: [structuredData, movedPages],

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
    announcementBar: {
      id: "ssdiskdb-1-0-client",
      content: 'The npm package is now 1.0, a client for an SSDiskDB server. Do you need a database inside your app? See <a href="/embedded/">0.5</a>.',
      isCloseable: true,
    },
    navbar: {
      title: "SSDiskDB",
      logo: { alt: "SSDiskDB logo", src: "images/logo-64.png", width: 32, height: 32 },
      items: [
        { to: "/install/", label: "Get started", position: "left" },
        { to: "/examples/", label: "Examples", position: "left" },
        { to: "/ai/overview/", label: "AI", position: "left", activeBaseRegex: "^/ai/" },
        { to: "/frameworks/", label: "Frameworks", position: "left" },
        { to: "/api/", label: "API", position: "left" },
        { href: `${WEBSITE}/docs/`, label: "All SSDiskDB docs", position: "right" },
        { href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb", label: "npm", position: "right" },
        { href: "https://jsr.io/@manojgowdain/ssdiskdb", label: "JSR", position: "right" },
        { href: repository, label: "GitHub", position: "right" },
      ],
    },
    footer: {
      style: "dark",
      links: [
        {
          title: "JavaScript",
          items: [
            { label: "Install", to: "/install/" },
            { label: "Examples", to: "/examples/" },
            { label: "AI applications", to: "/ai/overview/" },
            { label: "Frameworks", to: "/frameworks/" },
            { label: "API reference", to: "/api/" },
            { label: "Upgrade to 1.0", to: "/guides/upgrade-to-1-0/" },
            { label: "Version 0.5 (legacy)", to: "/embedded/" },
          ],
        },
        {
          title: "SSDiskDB",
          items: [
            { label: "Website", href: `${WEBSITE}/` },
            { label: "Install a server", href: `${WEBSITE}/install/` },
            { label: "All documentation", href: `${WEBSITE}/docs/` },
            { label: "Blog", href: `${WEBSITE}/blog/` },
          ],
        },
        {
          title: "Project",
          items: [
            { label: "npm package", href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb" },
            { label: "JSR package", href: "https://jsr.io/@manojgowdain/ssdiskdb" },
            { label: "Source and issues", href: repository },
            { label: "Apache-2.0 license", href: `${repository}/blob/main/LICENSE` },
          ],
        },
      ],
      copyright: "SSDiskDB is open source, under the Apache-2.0 license.",
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ["bash", "json"],
    },
    mermaid: { options: { flowchart: { useMaxWidth: false }, sequence: { useMaxWidth: false }, state: { useMaxWidth: false } } },
    tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
  } satisfies Preset.ThemeConfig,
};

export default config;
