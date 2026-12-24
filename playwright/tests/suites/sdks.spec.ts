// Every SDK's own tests: Node (1.0 and the 0.x package), Python, Go, Rust and Java.
import { engineBin, suite } from "../../lib/suite.ts";

suite("node-sdk: npm test", { cwd: "node-sdk", needs: ["npm"], minutes: 10, tags: ["@sdk", "@node"],
  steps: [{ command: "npm", args: ["ci", "--no-audit", "--no-fund"] }, { command: "npm", args: ["test"] }] });
suite("node 0.x package: npm test", { cwd: "legacy/node-0.x", needs: ["npm"], minutes: 20, tags: ["@sdk", "@node"],
  steps: [{ command: "npm", args: ["ci", "--no-audit", "--no-fund"] }, { command: "npm", args: ["run", "build"] }, { command: "npm", args: ["test"] }] });
suite("python-sdk: mypy and pytest", { cwd: "python-sdk", needs: ["python"], minutes: 15, tags: ["@sdk", "@python"],
  steps: [
    { command: "python", args: ["-m", "pip", "install", "--quiet", "-e", ".[dev]"] },
    { command: "python", args: ["-m", "mypy"] },
    { command: "python", args: ["-m", "pytest", "-q"], env: { SSDISKDB_SERVER: engineBin } },
  ] });
suite("go-sdk: go vet and go test", { cwd: "go-sdk", needs: ["go"], minutes: 15, tags: ["@sdk", "@go"],
  steps: [{ command: "go", args: ["vet", "./..."] }, { command: "go", args: ["test", "./..."] }] });
suite("rust-sdk: fmt, clippy, codegen check and tests", { cwd: "rust-sdk", needs: ["cargo"], minutes: 30, tags: ["@sdk", "@rust"],
  steps: [
    { command: "cargo", args: ["fmt", "--all", "--check"] },
    { command: "cargo", args: ["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"] },
    { command: "cargo", args: ["run", "--locked", "-p", "ssdiskdb-codegen", "--", "--check"] },
    { command: "cargo", args: ["test", "--locked"] },
  ] });
suite("java-sdk: mvn verify", { cwd: "java-sdk", needs: [process.env.CONFORMANCE_MAVEN || "mvn"], minutes: 20, tags: ["@sdk", "@java"],
  steps: [{ command: process.env.CONFORMANCE_MAVEN || "mvn", args: ["-q", "-B", "verify"] }] });
