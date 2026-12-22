// Writes the OpenAPI document that /v1/openapi.json serves to the repository's
// api-spec/openapi.json, the checked-in REST contract that other
// implementations (the Rust engine) are tested against. Run after `npm run build`.
//
//   node scripts/export-openapi.cjs          write it
//   node scripts/export-openapi.cjs --check  exit 1 if it is out of date
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const output = path.join(root, "..", "..", "api-spec", "openapi.json");
const relative = path.relative(root, output).replace(/\\/g, "/");
const { openApiDocument } = require(path.join(root, "dist", "cjs", "dashboard", "http-api.js"));

const expected = JSON.stringify(openApiDocument(), null, 2) + "\n";

if (process.argv.includes("--check")) {
  const current = fs.existsSync(output) ? fs.readFileSync(output, "utf8").replace(/\r\n/g, "\n") : "";
  if (current !== expected) {
    console.error(`${relative} is out of date: run npm run build && node scripts/export-openapi.cjs`);
    process.exit(1);
  }
  console.log(`${relative} is up to date`);
} else {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, expected);
  console.log(`Wrote ${relative}`);
}
