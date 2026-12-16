// The Node 0.5 package the golden generators read: node-sdk/ in the repository, or node-sdk/ if
// it has been renamed. Needs a build (npm run build) for dist/.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../../../..");
const dir = ["node-sdk", "node-sdk"].map((d) => path.join(root, d)).find((d) => fs.existsSync(path.join(d, "dist", "cjs", "core", "index.js")));
if (!dir) throw new Error("no built Node package: run `npm run build` in node-sdk/ (or node-sdk/)");
module.exports = { root, sdk: dir, dist: (rel) => path.join(dir, "dist", "cjs", rel) };
