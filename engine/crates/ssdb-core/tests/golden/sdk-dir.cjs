// The Node 0.5 package the golden generators read: legacy/node-0.x/ in the repository, or legacy/node-0.x/ if
// it has been renamed. Needs a build (npm run build) for dist/.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../../../..");
const dir = [path.join("legacy", "node-0.x")].map((d) => path.join(root, d)).find((d) => fs.existsSync(path.join(d, "dist", "cjs", "core", "index.js")));
if (!dir) throw new Error("no built Node package: run `npm run build` in legacy/node-0.x/ (or legacy/node-0.x/)");
module.exports = { root, sdk: dir, dist: (rel) => path.join(dir, "dist", "cjs", rel) };
