// The complete documentation is on https://ssdiskdb.manojgowda.in (repository
// ssdiskdb/website). This site, ssdiskdb.js.org, has only the JavaScript part.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const JS_SITE = "https://ssdiskdb.js.org";
export const WEBSITE = "https://ssdiskdb.manojgowda.in";

const SAME_PATH = new Set(["blog", "images", "nodejs", "python", "go", "bun", "deno", "ai"]);

/** Where the website has the page that ssdiskdb.js.org had at `path`. */
export function websitePath(path) {
  const first = path.split(/[/#?]/)[1];
  if (!first || SAME_PATH.has(first)) return path;
  if (first === "redis-alternative") return "/ssdiskdb-vs-redis/";
  return `/docs${path}`;
}

/** Where a visitor of a URL that is no longer on this site should go. */
export const movedTo = (path) => (path === "/sdks/nodejs/" ? `${JS_SITE}/api/` : WEBSITE + websitePath(path));

/** The checkout of ssdiskdb/website: SSDISKDB_WEBSITE, or the folder next to this repository. */
export function websiteFolder() {
  const folder = process.env.SSDISKDB_WEBSITE || join(dirname(fileURLToPath(import.meta.url)), "../../ssdiskdb-website");
  if (existsSync(join(folder, "content"))) return folder;
  console.error(`${folder} is not a checkout of https://github.com/ssdiskdb/website: clone it there, or set SSDISKDB_WEBSITE`);
  process.exit(1);
}
