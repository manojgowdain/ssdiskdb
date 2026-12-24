// The Go dashboard and CLI: React unit tests, Go tests, and the CLI end-to-end script.
import { delimiter, join } from "node:path";
import { root } from "../../lib/stack.ts";
import { engineBin, suite } from "../../lib/suite.ts";

// cli/test-port.sh needs ssdiskdb, ssdiskdb-server and ssdiskdb-dashboard on PATH.
const exe = process.platform === "win32" ? ".exe" : "";
const bin = join(root, "playwright", ".state", "bin");
const withBinaries = { PATH: [bin, join(root, "engine", "target", "debug"), process.env.PATH].join(delimiter) };

suite("dashboard web: typecheck and vitest", { cwd: "dashboard/web", needs: ["npm"], minutes: 10, tags: ["@dashboard"],
  steps: [
    { command: "npm", args: ["ci", "--no-audit", "--no-fund"] },
    { command: "npm", args: ["run", "typecheck"] },
    { command: "npm", args: ["test"] },
  ] });
suite("dashboard: go vet and go test", { cwd: "dashboard", needs: ["go"], minutes: 15, tags: ["@dashboard"],
  steps: [{ command: "go", args: ["vet", "./..."] }, { command: "go", args: ["test", "./..."] }] });
suite("dashboard and engine: OTLP tracing", { cwd: "dashboard", needs: ["go", engineBin], minutes: 2, tags: ["@dashboard", "@engine"],
  steps: [{ command: "go", args: ["test", "./internal/server", "-run", "^TestOTLPTracing$", "-count=1"], env: { SSDB_TRACE_ENGINE: engineBin } }] });
suite("cli: go vet and go test", { cwd: "cli", needs: ["go"], minutes: 15, tags: ["@cli"],
  steps: [{ command: "go", args: ["vet", "./..."] }, { command: "go", args: ["test", "./..."] }] });
suite("cli: end-to-end script (test/cli against a throwaway engine)", { cwd: ".", needs: ["bash", "go", "curl"], minutes: 20, tags: ["@cli"],
  steps: [
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb${exe}`), "./cmd/ssdiskdb"], cwd: "cli" },
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb-dashboard${exe}`), "./cmd/ssdiskdb-dashboard"], cwd: "dashboard" },
    { command: "bash", args: ["cli/test-port.sh"], env: withBinaries },
  ] });
// Saved servers (steps 14.12 and 14.13). The SSH and Docker part needs an image: see cli/test-context.sh.
suite("cli: contexts script", { cwd: ".", needs: ["bash", "go", "curl", engineBin], minutes: 5, tags: ["@cli"],
  steps: [
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb${exe}`), "./cmd/ssdiskdb"], cwd: "cli" },
    { command: "bash", args: ["cli/test-context.sh"], env: withBinaries },
  ] });
// Steps 14.16 to 14.18, with a real engine and dashboard.
suite("cli: setup, doctor and dashboard script", { cwd: ".", needs: ["bash", "go", "curl", engineBin], minutes: 5, tags: ["@cli"],
  steps: [
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb${exe}`), "./cmd/ssdiskdb"], cwd: "cli" },
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb-dashboard${exe}`), "./cmd/ssdiskdb-dashboard"], cwd: "dashboard" },
    { command: "bash", args: ["cli/test-setup.sh"], env: withBinaries },
  ] });
// Accounts, API keys (hashed, step 13.1), scopes (13.2) and backups with an
// encrypted object storage secret (13.3), against a throwaway engine; the
// backups script uses the loopback S3 fixture cli/s3-fixture.mjs.
suite("cli: accounts and backups scripts", { cwd: ".", needs: ["bash", "go", "curl", "node"], minutes: 15, tags: ["@cli"],
  steps: [
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb${exe}`), "./cmd/ssdiskdb"], cwd: "cli" },
    { command: "go", args: ["build", "-o", join(bin, `ssdiskdb-dashboard${exe}`), "./cmd/ssdiskdb-dashboard"], cwd: "dashboard" },
    { command: "bash", args: ["cli/test-accounts.sh"], env: withBinaries },
    { command: "bash", args: ["cli/test-backups.sh"], env: withBinaries },
  ] });
suite("legacy 0.x embedded dashboard matches the dashboard source", { cwd: "legacy/node-0.x", needs: ["node"], minutes: 2, tags: ["@dashboard"],
  steps: [{ command: "node", args: ["scripts/embed-dashboard-ui.cjs", "--check"] }] });
