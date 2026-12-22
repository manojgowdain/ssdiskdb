// Copies the contract proto from the repository's top-level proto/ folder
// (the single source of truth: proto/ssdiskdb/v1/data.proto) into this
// package's proto/ssdiskdb.proto, which npm, JSR and embed-proto.cjs use.
//
//   node scripts/sync-proto.cjs          copy it
//   node scripts/sync-proto.cjs --check  exit 1 if the copy differs
//
// When the top-level folder is absent (a Docker build that copies only sdk/,
// or an unpacked tarball) there is nothing to sync and the script does nothing.
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const source = path.join(root, "..", "..", "proto", "ssdiskdb", "v1", "data.proto");
const target = path.join(root, "proto", "ssdiskdb.proto");
const relative = (file) => path.relative(root, file).replace(/\\/g, "/");

if (!fs.existsSync(source)) {
  console.log(`${relative(source)} not found: keeping ${relative(target)} as it is`);
  process.exit(0);
}

const normalize = (text) => text.replace(/\r\n/g, "\n");
const expected = normalize(fs.readFileSync(source, "utf8"));
const current = fs.existsSync(target) ? normalize(fs.readFileSync(target, "utf8")) : "";

if (process.argv.includes("--check")) {
  if (current !== expected) {
    console.error(`${relative(target)} differs from ${relative(source)}: run node scripts/sync-proto.cjs`);
    process.exit(1);
  }
  console.log(`${relative(target)} matches ${relative(source)}`);
} else if (current !== expected) {
  fs.writeFileSync(target, expected);
  console.log(`Copied ${relative(source)} to ${relative(target)}`);
} else {
  console.log(`${relative(target)} is up to date`);
}
