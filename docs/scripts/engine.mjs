// Starts the real 1.0 engine on a temporary folder, for the examples in these docs.
//   SSDISKDB_ENGINE   the ssdiskdb-server program (default: the build in engine/target)
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const docs = join(dirname(fileURLToPath(import.meta.url)), "..");
export const repo = join(docs, "..");
const exe = `ssdiskdb-server${process.platform === "win32" ? ".exe" : ""}`;
// The sample 0.5 settings of the conformance tests, which register this app and its key.
const SERVER_ID = "app-a";
const API_KEY = "ssdb_corpus_app_a_0000000000000001";

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const isOpen = (port) => new Promise((resolve) => {
  const socket = net.connect(port, "127.0.0.1").on("connect", () => { socket.destroy(); resolve(true); }).on("error", () => resolve(false));
});

/** Starts it on a new temporary folder, or on `folder`, which it then does not delete. */
export async function startEngine(folder) {
  const program = [process.env.SSDISKDB_ENGINE, ...["release", "debug"].map((profile) => join(repo, "engine", "target", profile, exe))].find((path) => path && existsSync(path));
  if (!program) throw new Error("ssdiskdb-server not found: run `cargo build --release -p ssdb-server` in engine/, or set SSDISKDB_ENGINE");
  for (let attempt = 1; ; attempt++) {
    const dir = folder ?? mkdtempSync(join(tmpdir(), "ssdiskdb-docs-"));
    copyFileSync(join(repo, "conformance/corpus/sqlite/v0.5-config.sqlite"), join(dir, "ssdiskdb-config.sqlite"));
    const [http, grpc, redis] = [await freePort(), await freePort(), await freePort()];
    const child = spawn(program, ["--path", dir, "--host", "127.0.0.1", "--port", String(http), "--grpc-port", String(grpc), "--admin-port", "0", "--resp-port", String(redis)],
      { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NO_COLOR: "1" } });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const stop = async () => {
      if (child.exitCode === null) { child.kill(); await exited; }
      if (!folder) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    };
    const deadline = Date.now() + 20_000;
    while (child.exitCode === null && Date.now() < deadline) {
      if (await isOpen(http) && await isOpen(grpc) && await isOpen(redis)) {
        return { url: `ssdiskdb://${API_KEY}@127.0.0.1:${grpc}/${SERVER_ID}`, httpUrl: `ssdiskdb://${API_KEY}@127.0.0.1:${http}/${SERVER_ID}`, redisUrl: `redis://${SERVER_ID}:${API_KEY}@127.0.0.1:${redis}`, http, grpc, stop };
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await stop();
    if (attempt === 3) throw new Error(`${program} did not start`); // another program may have taken a port
  }
}
