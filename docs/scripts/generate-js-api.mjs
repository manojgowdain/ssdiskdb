// Writes the JavaScript API reference, content/api/*.md, for ssdiskdb.js.org.
//
// Every example in api-examples.mjs runs through the 1.0 client against the real
// engine, and the pages show the answers that came back. queues.md, messaging.md,
// locks.md, client.md and index.md are written by hand.
//
//   (cd ../node-sdk && npm run build); (cd ../legacy/node-0.x && npm run build)
//   npm run api:reference             # --check only compares
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { EXAMPLES, PAGES } from "./api-examples.mjs";
import { docs, repo, startEngine } from "./engine.mjs";

const { connect } = await import(pathToFileURL(join(repo, "node-sdk/dist/esm/index.js")).href);
// The one-line descriptions of the operations are kept with the 0.x package.
const { OPERATION_DOCS } = createRequire(import.meta.url)(join(repo, "legacy/node-0.x/dist/cjs/core/operation-docs.js"));
const guides = JSON.parse(readFileSync(join(docs, "scripts/js-guides.json"), "utf8"));

const engine = await startEngine();
const answers = {};
let methods;
try {
  const db = await connect(engine.url);
  methods = (name) => typeof db[name] === "function";
  for (const [name, example] of Object.entries(EXAMPLES).filter(([name]) => methods(name))) {
    await db.flushall();
    for (const [operation, ...args] of example.setup ?? []) await db[operation](...args);
    const answer = await db[name](...example.args);
    answers[name] = example.show ?? answer;
  }
  await db.close();
} finally {
  await engine.stop();
}

const js = (value) => inspect(value, { depth: 8, breakLength: 100, compact: 4 });
const source = (value) => JSON.stringify(value, null, 1).replace(/\n\s*/g, " ").replace(/"([A-Za-z_$][\w$]*)":/g, "$1:").replace(/\[ /g, "[").replace(/ \]/g, "]");
const fence = (code, title) => `\`\`\`js${title ? ` title="${title}"` : ""}\n${code}\n\`\`\``;
const changed = [];
function write(name, text) {
  const path = join(docs, "content/api", name);
  if (existsSync(path) && readFileSync(path, "utf8").replace(/\r\n/g, "\n") === text) return;
  changed.push(name);
  if (!process.argv.includes("--check")) writeFileSync(path, text);
}

PAGES.forEach((page, index) => {
  const ops = page.ops.filter(methods);
  const names = ops.slice(0, 4).join(", ");
  const guide = guides[page.file];
  write(`${page.file}.md`, `---
title: "${page.label}: JavaScript API"
description: "The ${page.label.toLowerCase()} methods of the SSDiskDB client for JavaScript and TypeScript: ${names}${ops.length > 4 ? " and more" : ""}, each with an example and its real answer."
keywords: ${JSON.stringify(ops.slice(0, 4).map((name) => `SSDiskDB ${name} JavaScript`))}
slug: /api/${page.file}/
sidebar_label: "${page.label}"
sidebar_position: ${index + 2}
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

${page.intro}

\`db\` is a [connected client](/api/client/).${guide ? ` For a complete program, see [${guide.title}](${guide.to}).` : ""}

${ops.map((name) => {
    const { params, summary, returns } = OPERATION_DOCS[name];
    const { args, varies } = EXAMPLES[name];
    const answer = varies ? `The answer is an object with ${Object.keys(answers[name]).map((key) => `\`${key}\``).join(", ")}.` : fence(js(answers[name]), "Answer");
    // The descriptions are those of the HTTP API; where it answers null, the client answers undefined.
    const answered = returns.replace(/</g, "&lt;").replace(/\bnull\b(?! at the end)/g, "undefined");
    return `## ${name} {#${name}}

\`${name}(${params})\`

${summary.replace(/</g, "&lt;")}

**Answers:** ${answered}

${fence(`await db.${name}(${args.map(source).join(", ")});`)}

${answer}
`;
  }).join("\n")}`);
});
if (process.argv.includes("--check") && changed.length) {
  console.error(`api-reference: out of date: ${changed.join(", ")}. Run npm run api:reference.`);
  process.exit(1);
}
console.log(`api-reference: ${Object.keys(answers).length} methods on ${PAGES.length} pages, ${changed.length} changed`);
process.exit(0);
