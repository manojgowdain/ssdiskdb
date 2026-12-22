// Step 10.1 check: the published package is the remote client only.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const npm = (args) => execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
  cwd: root, encoding: "utf8", shell: process.platform === "win32"
});

const NATIVE = ["level", "classic-level", "better-sqlite3", "leveldown", "node-gyp-build", "prebuild-install", "bindings"];

test("npm pack ships only the client, its types and the proto", () => {
  const [pack] = JSON.parse(npm(["pack", "--dry-run", "--json"]));
  const files = pack.files.map((file) => file.path.replace(/\\/g, "/"));
  assert.ok(files.includes("dist/cjs/index.js") && files.includes("dist/esm/index.js"), files.join("\n"));
  assert.ok(files.includes("proto/ssdiskdb.proto"));
  for (const file of files) {
    assert.match(file, /^(dist\/(cjs|esm)\/|proto\/ssdiskdb\.proto$|package\.json$|README\.md$|LICENSE$|CHANGELOG\.md$)/, `unexpected file ${file}`);
    assert.doesNotMatch(file, /dashboard|cli\/|server|resp\/|storage|config-store|backup|\.node$|\.sqlite$|\.ldb$/i, `engine, server, dashboard or CLI file ${file}`);
  }
});

test("the dependency tree has no native storage modules", () => {
  const pkg = require(path.join(root, "package.json"));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@grpc/grpc-js", "@grpc/proto-loader"]);
  assert.equal(pkg.bin, undefined, "the client has no command-line tool");
  const tree = JSON.parse(npm(["ls", "--all", "--omit=dev", "--json"]));
  const names = new Set();
  const walk = (deps = {}) => { for (const [name, info] of Object.entries(deps)) { names.add(name); walk(info.dependencies); } };
  walk(tree.dependencies);
  for (const name of NATIVE) assert.ok(!names.has(name), `${name} is in the dependency tree`);
});
