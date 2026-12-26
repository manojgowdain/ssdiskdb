// Builds the application on each page of content/frameworks/ from its titled
// code blocks, starts it against the real engine and calls it.
//
//   (cd ../node-sdk && npm run build)
//   node scripts/check-frameworks.mjs [express fastify hono nextjs nestjs]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { docs, repo, startEngine } from "./engine.mjs";

const isWin = process.platform === "win32";
const HIT = (response) => response.headers.get("x-cache");
const cached = async (get) => {
  const [first, second] = [await get("/products"), await get("/products")];
  return [HIT(first), HIT(second), JSON.stringify(await second.json())];
};
const cachedAnswer = ["MISS", "HIT", '[{"id":1,"name":"Lamp"}]'];
const node = ["node", ["app.mjs"]];
const apps = {
  express: {
    install: ["express"], start: node,
    call: async (get) => [...await cached(get), (await get("/products", "POST")).status, HIT(await get("/products")),
      (await Promise.all(Array.from({ length: 101 }, () => get("/products")))).some((response) => response.status === 429 && Number(response.headers.get("retry-after")) > 0)],
    expect: [...cachedAnswer, 201, "MISS", true],
  },
  fastify: {
    install: ["fastify", "fastify-plugin"], start: node,
    call: async (get) => { const [, ...rest] = await cached(get); return [...rest, (await (await get("/visits", "POST")).json()).visits]; },
    expect: [...cachedAnswer.slice(1), 1],
  },
  hono: {
    install: ["hono", "@hono/node-server"], start: node,
    call: async (get) => { const [, ...rest] = await cached(get); return [...rest, (await (await get("/visits", "POST")).json()).visits]; },
    expect: [...cachedAnswer.slice(1), 1],
  },
  nextjs: {
    install: ["next", "react", "react-dom", "typescript", "@types/node", "@types/react"],
    files: { "app/layout.tsx": "export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n" },
    build: ["node", ["node_modules/next/dist/bin/next", "build"]], start: ["node", ["node_modules/next/dist/bin/next", "start"]],
    call: async (get) => { const [first, second] = [await get("/api/products"), await get("/api/products")]; const pages = [await (await get("/")).text(), await (await get("/")).text()];
      return [HIT(first), HIT(second), pages.map((page) => page.match(/Visits: (?:<!-- -->)?(\d+)/)?.[1]).join()]; },
    expect: ["MISS", "HIT", "1,2"],
  },
  nestjs: {
    install: ["@nestjs/core", "@nestjs/common", "@nestjs/platform-express", "reflect-metadata", "rxjs", "typescript@5", "@types/node"],
    files: { "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", strict: true, skipLibCheck: true, experimentalDecorators: true, emitDecoratorMetadata: true, outDir: "dist", rootDir: "src", types: ["node"] }, include: ["src"] }) },
    build: ["node", ["node_modules/typescript/bin/tsc"]], start: ["node", ["dist/main.js"]],
    call: async (get) => [(await (await get("/products")).json()).cached, (await (await get("/products")).json()).cached],
    expect: [false, true],
  },
};

const wanted = process.argv.slice(2);
const names = Object.keys(apps).filter((name) => !wanted.length || wanted.includes(name));
const work = mkdtempSync(join(tmpdir(), "ssdiskdb-frameworks-"));
const run = (command, args, cwd, env) => new Promise((resolve, reject) => {
  let log = "";
  const child = spawn(command, args, { cwd, shell: isWin && command === "npm", env: { ...process.env, ...env, NEXT_TELEMETRY_DISABLED: "1" } });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { log += chunk; });
  child.on("close", (code) => (code === 0 ? resolve(log) : reject(new Error(`${command} ${args.join(" ")} failed\n${log.slice(-3000)}`))));
});
const freePort = () => new Promise((resolve) => { const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

async function check(name) {
  const app = apps[name];
  const dir = join(work, name);
  const text = readFileSync(join(docs, "content/frameworks", `${name}.md`), "utf8").replace(/\r\n/g, "\n");
  const files = { "package.json": JSON.stringify({ name: "app", private: true, type: "module" }), ...app.files };
  for (const [, path, code] of text.matchAll(/^```(?:js|ts|tsx) title="([^"]+)"\n([\s\S]*?)^```$/gm)) files[path] = code;
  for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content); }
  await run("npm", ["install", "--no-audit", "--no-fund", "--prefer-offline", ...app.install, archive], dir);
  if (app.build) await run(...app.build, dir); // without SSDISKDB_URL: a build needs no server
  const engine = await startEngine();
  const port = await freePort();
  let log = "";
  const server = spawn(app.start[0], app.start[1], { cwd: dir, env: { ...process.env, SSDISKDB_URL: engine.url, PORT: String(port) } });
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { log += chunk; });
  try {
    const get = (path, method = "GET") => fetch(`http://localhost:${port}${path}`, { method });
    for (const deadline = Date.now() + 30_000; ;) {
      try { await get("/not-a-page"); break; } catch (error) {
        if (server.exitCode !== null || Date.now() > deadline) throw new Error(`the application did not start\n${log}`, { cause: error });
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    const got = await app.call(get);
    if (JSON.stringify(got) !== JSON.stringify(app.expect)) throw new Error(`answered ${JSON.stringify(got)}, not ${JSON.stringify(app.expect)}\n${log}`);
  } finally {
    const exited = server.exitCode === null && new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
    await engine.stop();
  }
}

const archive = join(work, JSON.parse(await run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", `"${work}"`.replaceAll('"', isWin ? '"' : "")], join(repo, "node-sdk")))[0].filename);
let failed = 0;
const queue = [...names];
await Promise.all([1, 2].map(async () => {
  for (let name; (name = queue.shift());) {
    try { await check(name); console.log(`ok   ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`); }
  }
}));
rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
console.log(`check-frameworks: ${names.length} applications, ${failed} failed`);
process.exit(failed ? 1 : 0);
