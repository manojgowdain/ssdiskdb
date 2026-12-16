const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");

test("the embedded gRPC schema matches proto/ssdiskdb.proto", () => {
  const result = spawnSync(process.execPath, [path.join(root, "scripts", "embed-proto.cjs"), "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("the gRPC client and server do not read the .proto file at runtime", () => {
  // Under Deno/JSR there is no file to read (the package is https modules), so a
  // file lookup can only fail there. Both must load the embedded schema.
  for (const file of ["client.ts", "server.ts"]) {
    const sourceText = fs.readFileSync(path.join(root, "core", "grpc", file), "utf8");
    assert.doesNotMatch(sourceText, /loadSync\(|proto-path/, `core/grpc/${file} still loads the schema from a file`);
    assert.match(sourceText, /SSDISKDB_PROTO_JSON/, `core/grpc/${file} does not use the embedded schema`);
  }
});
