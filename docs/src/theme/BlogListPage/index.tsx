// Docusaurus's blog list page, plus a visible H1 and an introduction (the
// stock page has no heading, which leaves /blog/ without an H1).
import React, { type ReactNode } from "react";
import clsx from "clsx";
import Link from "@docusaurus/Link";
import useDocusaurusContext from "@docusaurus/useDocusaurusContext";
import { PageMetadata, HtmlClassNameProvider, ThemeClassNames } from "@docusaurus/theme-common";
import BlogLayout from "@theme/BlogLayout";
import BlogListPaginator from "@theme/BlogListPaginator";
import SearchMetadata from "@theme/SearchMetadata";
import BlogPostItems from "@theme/BlogPostItems";
import BlogListPageStructuredData from "@theme/BlogListPage/StructuredData";
import Heading from "@theme/Heading";
import type { Props } from "@theme/BlogListPage";

function BlogListPageMetadata(props: Props): ReactNode {
  const { metadata } = props;
  const { siteConfig: { title: siteTitle } } = useDocusaurusContext();
  const { blogDescription, blogTitle, permalink } = metadata;
  const title = permalink === "/" ? siteTitle : blogTitle;
  return (
    <>
      <PageMetadata title={title} description={blogDescription} />
      <SearchMetadata tag="blog_posts_list" />
    </>
  );
}

export default function BlogListPage(props: Props): ReactNode {
  const { metadata, items, sidebar } = props;
  return (
    <HtmlClassNameProvider className={clsx(ThemeClassNames.wrapper.blogPages, ThemeClassNames.page.blogListPage)}>
      <BlogListPageMetadata {...props} />
      <BlogListPageStructuredData {...props} />
      <BlogLayout sidebar={sidebar}>
        <header className="margin-bottom--lg">
          <Heading as="h1">SSDiskDB Blog</Heading>
          <p>
            Tutorials and explanations for SSDiskDB, the disk-first key-value database for Node.js: persistent
            caching, TTLs, data structures, transactions, backups, production setup and moving from Redis. Every
            runnable example is executed against the current release before publishing. New to SSDiskDB? Start with{" "}
            <Link to="/blog/getting-started-with-ssdiskdb/">Getting Started</Link> or the{" "}
            <Link to="/guides/how-to-install-ssdiskdb/">installation guide</Link>.
          </p>
        </header>
        <BlogPostItems items={items} />
        <BlogListPaginator metadata={metadata} />
      </BlogLayout>
    </HtmlClassNameProvider>
  );
}
