// Checks the contract protos in the repository's proto/ folder:
//   - data.proto and admin.proto parse and every type resolves;
//   - every RPC of SSDiskDBAdmin is named in admin.proto's route/CLI table;
//   - every maintenance operation (ADMIN_OPERATIONS) has an admin RPC.
// Run after `npm run build` (it reads the built operation catalog).
//
//   node scripts/check-proto.cjs
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const protoDir = path.join(root, "..", "..", "proto", "ssdiskdb", "v1");
const loaderDir = path.dirname(require.resolve("@grpc/proto-loader/package.json"));
const protobuf = require(require.resolve("protobufjs", { paths: [loaderDir] }));
const { ADMIN_OPERATIONS } = require(path.join(root, "dist", "cjs", "core", "operation-catalog.js"));

// The admin RPC that serves each maintenance operation.
const RPC_FOR_OPERATION = {
  info: "Info", health: "Health", usage: "Usage", metricsText: "MetricsText",
  checkIntegrity: "CheckIntegrity", compact: "Compact", setReadOnly: "SetReadOnly",
  cacheStats: "CacheStats", cacheInvalidate: "CacheInvalidate", cacheWarm: "CacheWarm",
  backup: "BackupToFile", backupNow: "BackupNow", backupStatus: "BackupStatus",
  manageBackups: "ManageBackups", restore: "RestoreFromFile",
  exportData: "ExportData", importData: "ImportData"
};

const problems = [];
function load(file, serviceName) {
  const loaded = new protobuf.Root().loadSync(path.join(protoDir, file));
  loaded.resolveAll();
  const service = loaded.lookupService(serviceName);
  console.log(`${file}: ${Object.keys(service.methods).length} RPCs`);
  return service;
}

load("data.proto", "ssdiskdb.v1.SSDiskDB");
const admin = load("admin.proto", "ssdiskdb.admin.v1.SSDiskDBAdmin");

const header = fs.readFileSync(path.join(protoDir, "admin.proto"), "utf8").split(/^syntax/m)[0];
for (const rpc of Object.keys(admin.methods)) {
  if (!new RegExp(`\\b${rpc}\\b`).test(header)) problems.push(`admin RPC ${rpc} is missing from the route/CLI table in admin.proto`);
}
for (const { name } of ADMIN_OPERATIONS) {
  const rpc = RPC_FOR_OPERATION[name];
  if (!rpc) problems.push(`maintenance operation ${name} has no entry in RPC_FOR_OPERATION (scripts/check-proto.cjs)`);
  else if (!admin.methods[rpc]) problems.push(`maintenance operation ${name} needs admin RPC ${rpc}`);
}

if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log("proto contract OK");
