// Keeps old links working. GitHub Pages cannot redirect, so every published URL
// that is no longer a page here (scripts/published-urls.json) becomes a small page
// that sends visitors, with their #section, and search engines to its new place.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { movedTo } from "../website.mjs";

export const published = JSON.parse(readFileSync(new URL("../scripts/published-urls.json", import.meta.url), "utf8"));

export default function movedPages() {
  return {
    name: "moved-pages",
    async postBuild({ outDir }) {
      for (const path of published) {
        const folder = join(outDir, path);
        if (existsSync(join(folder, "index.html"))) continue;
        const to = movedTo(path);
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "index.html"), `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>This page has moved</title>
<link rel="canonical" href="${to}">
<script>location.replace("${to}" + location.search + location.hash)</script>
<meta http-equiv="refresh" content="0; url=${to}">
</head>
<body><p>This page has moved to <a href="${to}">${to}</a>.</p></body>
</html>
`);
      }
    }
  };
}
