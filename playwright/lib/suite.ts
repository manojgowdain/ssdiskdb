// Runs one of the project's own test suites (cargo, npm, go test, pytest, Maven,
// bash scripts) as a Playwright test: one report for the whole project. The suite's
// output is attached to the report; a failure shows its last lines.
import { test, expect } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { root } from "./stack.ts";

const isWin = process.platform === "win32";

export interface SuiteStep { command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
export interface SuiteOptions {
  /** Folder, relative to the repository root, the steps run in unless a step names another. */
  cwd: string;
  steps: SuiteStep[];
  /** Commands that must be on PATH; the test is skipped (with the reason) when one is missing. */
  needs: string[];
  minutes: number;
  tags?: string[];
}

const found = new Map<string, boolean>();
export function onPath(command: string): boolean {
  if (isAbsolute(command)) return existsSync(command);
  if (!found.has(command)) {
    const probe = isWin ? spawnSync("where", [command], { stdio: "ignore" }) : spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" });
    found.set(command, probe.status === 0);
  }
  return found.get(command)!;
}

function runStep(step: SuiteStep, cwd: string, log: string[]): Promise<number> {
  return new Promise((done) => {
    log.push(`\n$ ${[step.command, ...(step.args ?? [])].join(" ")}   (in ${cwd})\n`);
    const child = spawn(step.command, step.args ?? [], {
      cwd, shell: isWin, env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...step.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const take = (chunk: Buffer) => log.push(chunk.toString());
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) => { log.push(String(error)); done(127); });
    child.on("close", (code) => done(code ?? 1));
  });
}

export function suite(title: string, options: SuiteOptions): void {
  test(title, { tag: options.tags ?? [] }, async ({}, testInfo) => {
    test.setTimeout(options.minutes * 60_000);
    for (const command of options.needs) test.skip(!onPath(command), `${command} is not on PATH`);
    const log: string[] = [];
    let code = 0;
    for (const step of options.steps) {
      code = await runStep(step, join(root, step.cwd ?? options.cwd), log);
      if (code !== 0) break;
    }
    const output = log.join("");
    await testInfo.attach("output", { body: output, contentType: "text/plain" });
    const tail = output.split("\n").slice(-60).join("\n");
    expect(code, `${title} failed. Last lines:\n${tail}`).toBe(0);
  });
}

/** The engine's debug build, used by suites that start their own server. */
export const engineBin = join(root, "engine", "target", "debug", `ssdiskdb-server${isWin ? ".exe" : ""}`);
