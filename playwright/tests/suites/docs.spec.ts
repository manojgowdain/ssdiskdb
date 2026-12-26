// ssdiskdb.js.org: the site builds and no published URL is lost.
// Its programs run in sdks.spec.ts, because they need the freshly built packages.
import { suite } from "../../lib/suite.ts";

suite("docs: site builds and old links lead somewhere", { cwd: "docs", needs: ["npm"], minutes: 15, tags: ["@docs"],
  steps: [{ command: "npm", args: ["ci", "--no-audit", "--no-fund"] }, { command: "npm", args: ["run", "typecheck"] }, { command: "npm", args: ["run", "build"] }] });
