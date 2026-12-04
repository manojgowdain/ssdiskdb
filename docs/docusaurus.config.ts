import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";
import { themes as prismThemes } from "prism-react-renderer";

const repository = "https://github.com/manojgowdain/ssdiskdb";

const config: Config = {
  title: "SSDiskDB",
  tagline: "A disk-first key-value database for Node.js, built on LevelDB",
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
        },
        blog: false,
        theme: { customCss: "./src/css/custom.css" },
        sitemap: { changefreq: "weekly", priority: 0.5, filename: "sitemap.xml" },
      } satisfies Preset.Options,
    ],
  ],

  themes: [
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

  headTags: [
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
    navbar: {
      title: "SSDiskDB",
      logo: { alt: "SSDiskDB logo", src: "images/logowithoutbg.png" },
      items: [
        { to: "/guides/how-to-install-ssdiskdb/", label: "Get started", position: "left" },
        { to: "/guides/", label: "Guides", position: "left", activeBaseRegex: "^/guides/" },
        { to: "/features/", label: "Features", position: "left", activeBaseRegex: "^/features/" },
        { to: "/protocols/", label: "API", position: "left" },
        { to: "/security/", label: "Security", position: "left", activeBaseRegex: "^/security/" },
        { to: "/reference/", label: "Reference", position: "left" },
        { to: "/ai/", label: "For AI agents", position: "right" },
        { href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb", label: "npm", position: "right" },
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
            { label: "Guides", to: "/guides/" },
            { label: "Reference", to: "/reference/" },
            { label: "For AI agents", to: "/ai/" },
            { label: "Questions", to: "/questions/" },
          ],
        },
        {
          title: "Interfaces",
          items: [
            { label: "Node.js API", to: "/api/" },
            { label: "HTTP RPC", to: "/rest-api/" },
            { label: "gRPC", to: "/grpc/" },
            { label: "RESP2", to: "/resp/" },
            { label: "CLI", to: "/cli/" },
            { label: "Dashboard", to: "/dashboard/" },
          ],
        },
        {
          title: "Project",
          items: [
            { label: "npm package", href: "https://www.npmjs.com/package/@manojgowdain/ssdiskdb" },
            { label: "JSR package", href: "https://jsr.io/@manojgowdain/ssdiskdb" },
            { label: "Source and issues", href: repository },
            { label: "Blog: SSD/NVMe caching", href: "https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching" },
            { label: "Manoj Gowda, developer", href: "https://manojgowda.in/" },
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
