// The cross-language conformance suites (conformance/run.mjs) against a throwaway
// Rust server: one test per client and transport.
import { suite } from "../../lib/suite.ts";

const maven = process.env.CONFORMANCE_MAVEN || "mvn";
const suites: Array<[name: string, needs: string[]]> = [
  ["node", ["node"]], ["shared", ["node"]],
  ["python", ["python"]], ["python-grpc", ["python"]], ["python-shared", ["python"]], ["python-shared-grpc", ["python"]],
  ["go", ["go"]], ["go-grpc", ["go"]], ["go-shared", ["go"]], ["go-shared-grpc", ["go"]],
  ["rust", ["cargo"]], ["rust-grpc", ["cargo"]],
  ["java", [maven]], ["java-grpc", [maven]],
];
for (const [name, needs] of suites) {
  suite(`conformance: ${name}`, { cwd: ".", needs, minutes: 20, tags: ["@conformance"],
    steps: [{ command: "node", args: ["conformance/run.mjs", "--rust"], env: { CONFORMANCE_SUITES: name } }] });
}
// One copy of a 0.5 folder: 0.5, 1.0, 0.5, 1.0, with these suites after every switch.
suite("release drill: 0.5 to 1.0, back and again", { cwd: ".", needs: ["node"], minutes: 15, tags: ["@conformance"],
  steps: [{ command: "node", args: ["conformance/release-drill.mjs"], env: { CONFORMANCE_SUITES: "node,shared" } }] });
