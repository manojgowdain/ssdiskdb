const test = require("node:test");
const assert = require("node:assert/strict");
const { validateSite } = require("../scripts/validate-site.cjs");
const { cases, validateSearchQueries } = require("./seo-search-cases.cjs");
const { searchDocuments } = require("../assets/search-core.js");

test("SEO routes, metadata, sitemaps, internal links, and search index validate", async () => {
  await validateSite();
});

test("documentation search ranks the expected page for common developer questions", () => {
  const index = require("../search-index.json");
  validateSearchQueries(index, searchDocuments);
  assert.equal(cases.length, 10);
});
