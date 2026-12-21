// Extracts every "METHOD /api/..." route mocked via src/test/server.ts in the
// dashboard UI tests into dashboard/internal/server/testdata/ui-routes.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const uiSrc = path.join(root, "dashboard/web/src");
const outPath = path.join(root, "dashboard/internal/server/testdata/ui-routes.json");

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (/\.test\.tsx?$/.test(entry.name) && entry.name !== "GoBackend.test.tsx") files.push(full);
  }
  return files;
}

const routePattern = /"(GET|POST|PUT|DELETE|PATCH) (\/api\/[^"]+)"/g;
const byRoute = new Map();

for (const file of walk(uiSrc).sort()) {
  const rel = path.relative(root, file).replaceAll("\\", "/");
  const content = fs.readFileSync(file, "utf8");
  for (const match of content.matchAll(routePattern)) {
    const key = `${match[1]} ${match[2]}`;
    if (!byRoute.has(key)) byRoute.set(key, new Set());
    byRoute.get(key).add(rel);
  }
}

const routes = [...byRoute.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([route, sources]) => {
    const [method, apiPath] = route.split(" ");
    return { method, path: apiPath, sources: [...sources].sort() };
  });

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify({ generatedFrom: "dashboard/web/src/test/server.ts", routes }, null, 2) + "\n");
console.log(`Wrote ${routes.length} routes to ${path.relative(root, outPath).replaceAll("\\", "/")}`);
