const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("documentation site artifacts that exist in this repository", () => {
  const root = path.resolve(__dirname, "..");
  const index = path.join(root, "index.html");
  assert.equal(fs.existsSync(index), true);
  const html = fs.readFileSync(index, "utf8");
  assert.match(html, /SSDiskDB/);
  assert.equal(fs.existsSync(path.join(root, "readme.md")), true);

  const vitepress = path.join(root, "website", ".vitepress");
  const aiagentsPage = path.join(root, "website", "aiagents", "index.md");
  const aiagentsJson = path.join(root, "website", "public", "aiagents.json");
  if (fs.existsSync(vitepress) || fs.existsSync(aiagentsPage) || fs.existsSync(aiagentsJson)) {
    assert.equal(fs.existsSync(aiagentsJson), true, "/aiagents.json is required when the docs site is present");
  } else {
    assert.equal(fs.existsSync(path.join(root, "aiagents")), false);
    assert.equal(fs.existsSync(path.join(root, "aiagents.json")), false);
  }
});

test("documentation site has valid internal links and implementation-backed claims", () => {
  const root = path.resolve(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const idSet = new Set(ids);
  assert.equal(idSet.size, ids.length, "HTML ids must be unique");

  for (const [, target] of html.matchAll(/\bhref="#([^"]+)"/g)) {
    assert.equal(idSet.has(target), true, `internal link target #${target} must exist`);
  }

  assert.match(html, /<title>SSDiskDB Documentation/);
  assert.match(html, /rel="canonical"/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /https:\/\/ssdiskdb\.js\.org\/images\/logowithoutbg\.png/);
  assert.match(html, /Methods by transport/);
  assert.match(html, /shared namespace wrapper/i);
  assert.match(html, /getAllKeysPage/);
  assert.match(html, /ssdiskdb db call/);
  assert.match(html, /Data Operations panel/);
  assert.match(html, /RESP3/);
  assert.match(html, /Not supported/);
  assert.match(html, /navigator\.clipboard\.writeText/);
  assert.equal(fs.existsSync(path.join(root, "docs", "DOCUMENTATION_AUDIT.md")), true);
  assert.equal(fs.existsSync(path.join(root, "docs", "DOCUMENTATION_FEATURE_MATRIX.md")), true);
});
