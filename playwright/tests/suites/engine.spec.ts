// The Rust engine: formatting, lints and every crate's tests.
import { suite } from "../../lib/suite.ts";

suite("engine: cargo fmt --check", { cwd: "engine", needs: ["cargo"], minutes: 5, tags: ["@engine"],
  steps: [{ command: "cargo", args: ["fmt", "--all", "--check"] }] });
suite("engine: clippy -D warnings", { cwd: "engine", needs: ["cargo"], minutes: 30, tags: ["@engine"],
  steps: [{ command: "cargo", args: ["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"] }] });
suite("engine: cargo test --workspace", { cwd: "engine", needs: ["cargo"], minutes: 40, tags: ["@engine"],
  steps: [{ command: "cargo", args: ["test", "--workspace", "--locked"] }] });
