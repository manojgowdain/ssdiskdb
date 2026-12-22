const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const repo = path.resolve(root, "..", "..");
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

test("npm, Deno, and JSR manifests use the scoped package identity", () => {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  const deno = readJson("deno.json");
  const jsr = readJson("jsr.json");

  for (const metadata of [pkg, deno, jsr]) {
    assert.equal(metadata.name, "@manojgowdain/ssdiskdb");
    assert.equal(metadata.version, "0.5.1");
    assert.equal(metadata.license, "Apache-2.0");
  }
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(pkg.bin.ssdiskdb.replace(/^\.\//, ""), "dist/cjs/cli/index.js");
  assert.deepEqual(jsr.publish.include, deno.publish.include);
  assert.ok(jsr.publish.include.includes("proto/ssdiskdb.proto"));
  assert.equal(pkg.repository.url, "git+https://github.com/manojgowdain/ssdiskdb.git");
  assert.equal(pkg.homepage, "https://ssdiskdb.js.org/");
  assert.match(fs.readFileSync(path.join(root, "README.md"), "utf8"), /actions\/workflows\/ci\.yml\/badge\.svg/);
  assert.equal(fs.existsSync(path.join(repo, ".github", "workflows", "ci.yml")), true);
  assert.match(fs.readFileSync(path.join(root, "LICENSE"), "utf8"), /Apache License\s+Version 2\.0/);
});

test("package metadata does not claim production readiness while known auth gaps remain", () => {
  const pkg = readJson("package.json");
  const status = fs.readFileSync(path.join(repo, "docs", "IMPLEMENTATION_STATUS.md"), "utf8");
  // IMPLEMENTATION_STATUS.md still lists a missing audit log. Until it is
  // resolved, npm must not advertise the package as production-ready.
  if (/no audit log/i.test(status)) {
    const claims = (pkg.keywords || []).filter((keyword) => /production[- ]?ready/i.test(keyword));
    assert.deepEqual(claims, []);
    assert.doesNotMatch(pkg.description || "", /production[- ]?ready/i);
  }
});
