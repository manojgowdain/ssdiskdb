// Renders seo/keywords.mjs to SEO_KEYWORD_DATABASE.md and checks it:
// at least 100 unique keywords, and every target page exists in the build.
import { writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { categories } from "./keywords.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rows = Object.values(categories).flat();
const problems = [];
const seen = new Set();
for (const row of rows) {
  if (row.length !== 8) problems.push(`malformed: ${row[0]}`);
  if (seen.has(row[0])) problems.push(`duplicate keyword: ${row[0]}`);
  seen.add(row[0]);
  if (existsSync(join(root, "build")) && !existsSync(join(root, "build", row[5].slice(1), "index.html"))) {
    problems.push(`missing page ${row[5]} for "${row[0]}"`);
  }
}
if (rows.length < 100) problems.push(`only ${rows.length} keywords`);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const intents = { I: "Informational", C: "Commercial", T: "Transactional", N: "Navigational" };
const cell = (text) => String(text).replace(/\|/g, "\\|");
let md = `# SSDiskDB SEO keyword database

${rows.length} keywords in ${Object.keys(categories).length} groups, each mapped to one target page. Generated from \`docs/seo/keywords.mjs\` with \`node seo/render-keywords.mjs\`.

**Search volume and keyword difficulty are not included.** They were not measured and must come from an external tool (Google Search Console, Google Keyword Planner, Ahrefs, Semrush or similar) before prioritising work. Intent is a judgement from the query wording.

Rules followed: one primary page per search intent (pages do not compete for the same primary keyword), the year 2027 is used only on the one article where planning context makes it meaningful, and every claim in a title or description is supported by the target page.

`;
for (const [name, list] of Object.entries(categories)) {
  md += `## ${name} (${list.length})\n\n| Keyword | Secondary | Intent | SEO title variation | Meta description variation | Target page | Suggested H1 | FAQ question |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n`;
  for (const [keyword, secondary, intent, title, description, url, h1, faq] of list) {
    md += `| ${cell(keyword)} | ${cell(secondary || "—")} | ${intents[intent]} | ${cell(title)} | ${cell(description)} | [${url}](https://ssdiskdb.js.org${url}) | ${cell(h1)} | ${cell(faq)} |\n`;
  }
  md += "\n";
}
const pages = new Map();
for (const row of rows) pages.set(row[5], [...(pages.get(row[5]) ?? []), row[0]]);
md += "## Keywords by target page\n\n| Page | Keywords |\n| --- | --- |\n";
for (const [url, keywords] of [...pages].sort()) md += `| ${url} | ${keywords.map(cell).join("; ")} |\n`;
writeFileSync(join(root, "SEO_KEYWORD_DATABASE.md"), md);
console.log(`render-keywords: ${rows.length} keywords, ${pages.size} target pages`);
