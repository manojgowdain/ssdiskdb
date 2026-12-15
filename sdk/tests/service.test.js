// `ssdiskdb service` and `ssdiskdb backups`: what can be checked without registering anything with the OS.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { tempDir } = require("./helpers.cjs");
const service = require("../dist/cjs/cli/service.js");

const CLI = path.resolve(__dirname, "../dist/cjs/cli/index.js");
const definition = {
  name: "ssdiskdb", manager: "systemd", system: false, node: "/usr/bin/node", cli: "/opt/ssdiskdb/cli/index.js", envFile: "/home/a b/secrets.env",
  startArgs: ["--path", "/home/a b/100%$HOME/data", "--port", "8971"], dataPath: "/home/a b/data", port: 8971, logFile: "/home/a b/log"
};

function run(args, env = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 30_000 });
  return { code: result.status, out: result.stdout + result.stderr };
}

test("start options are checked and paths made absolute", () => {
  const cwd = process.platform === "win32" ? "C:\\work" : "/work";
  assert.deepEqual(service.parseStartArgs(["--port", "9000", "--path", "data", "--read-only", "--env-file", "x.env"], cwd), {
    startArgs: ["--port", "9000", "--path", path.join(cwd, "data"), "--read-only"], envFile: path.join(cwd, "x.env")
  });
  assert.throws(() => service.parseStartArgs(["--resp-password", "hunter2"]), (error) => /--env-file/.test(error.message) && !/hunter2/.test(error.message));
  assert.throws(() => service.parseStartArgs(["--port"]), /needs a value/);
  assert.throws(() => service.parseStartArgs(["--path", 'a"b']), /quotes/);
  assert.throws(() => service.parseStartArgs(["--unknown", "x"]), /does not accept/);
});

test("the systemd unit quotes paths and escapes % and $", () => {
  const unit = service.systemdUnit(definition);
  assert.match(unit, /^ExecStart="\/usr\/bin\/node" "--env-file=\/home\/a b\/secrets\.env" "\/opt\/ssdiskdb\/cli\/index\.js" "start" "--path" "\/home\/a b\/100%%\$\$HOME\/data" "--port" "8971"$/m);
  assert.match(unit, /^Restart=on-failure$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
  assert.match(service.systemdUnit({ ...definition, system: true }), /^WantedBy=multi-user\.target$/m);
});

test("the launchd file is valid XML whatever the path holds", () => {
  const plist = service.launchdPlist({ ...definition, startArgs: ["--path", "/a & <b>"] });
  assert.match(plist, /<string>\/a &amp; &lt;b&gt;<\/string>/);
  assert.match(plist, /<key>Label<\/key><string>org\.js\.ssdiskdb\.ssdiskdb<\/string>/);
});

test("the Windows launcher runs the supervisor hidden", () => {
  const script = service.windowsLauncher({ ...definition, node: "C:\\Program Files\\nodejs\\node.exe", cli: "C:\\cli.js" }, "C:\\home");
  assert.match(script, /shell\.Run """C:\\Program Files\\nodejs\\node\.exe"" ""C:\\cli\.js"" service supervise --name ssdiskdb", 0, False/);
});

test("without an installed service, status says how to install it", () => {
  const home = { SSDISKDB_HOME: tempDir() };
  const status = run(["service", "status"], home);
  assert.equal(status.code, 3);
  assert.match(status.out, /ssdiskdb service install/);
  assert.equal(run(["service", "stop"], home).code, 1);
  assert.match(run(["service", "nonsense"], home).out, /Unknown service command/);
});

test("ssdiskdb backups: create, list, restore with a safety copy, delete", () => {
  const db = ["--path", path.join(tempDir(), "db")];
  assert.equal(run(["db", "call", "set", '["a",1]', ...db]).code, 0);
  const { name } = JSON.parse(run(["backups", "create", "--json", ...db]).out);
  run(["db", "call", "set", '["a",2]', ...db]);
  assert.match(run(["backups", "restore", name, ...db]).out, /Add --yes/);
  assert.match(run(["backups", "restore", name, "--yes", ...db]).out, /Restored 1 records/);
  assert.equal(run(["db", "call", "get", '["a"]', ...db]).out.trim(), "1");
  assert.match(run(["backups", ...db]).out, /before-restore-/);
  assert.match(run(["backups", "delete", name, "--yes", ...db]).out, /Deleted/);
  assert.match(run(["backups", "schedule", "--every", "60", "--keep", "3", ...db]).out, /every 60 min, keeping 3/);
  assert.match(run(["backups", "connect", "--endpoint", "http://127.0.0.1:1", "--region", "x", "--bucket", "abc", ...db], { AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" }).out, /AWS_ACCESS_KEY_ID/);
});

test("ssdiskdb usage prints a report and JSON", () => {
  const db = ["--path", path.join(tempDir(), "db")];
  run(["db", "call", "hset", '["profile","role","admin"]', ...db]);
  assert.match(run(["usage", ...db]).out, /Largest keys[\s\S]*profile\s+hash/);
  const report = JSON.parse(run(["usage", "--json", ...db]).out);
  assert.equal(report.keys, 1);
});
