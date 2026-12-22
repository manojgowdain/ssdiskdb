// One test run for the whole project. Projects:
//   api        the engine's HTTP API and Pub/Sub, the dashboard's JSON API (no browser)
//   dashboard  the dashboard in Chromium
//   suites     every existing suite: engine, SDKs, dashboard, CLI, conformance
// The stack (engine + dashboard) is started once by global-setup.ts; each spec
// sets its baseURL from lib/env.ts.
import { defineConfig, devices } from "@playwright/test";
import { adminState } from "./lib/env.ts";

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./global-setup.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: Number(process.env.SSDB_E2E_WORKERS) || 2,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }], ["junit", { outputFile: "test-results/junit.xml" }], ["github"]]
    : [["list"], ["html", { open: "never" }]],
  use: { trace: "retain-on-failure", screenshot: "only-on-failure", video: "retain-on-failure" },
  projects: [
    { name: "api", testDir: "./tests/api", use: { storageState: adminState } },
    {
      name: "dashboard",
      testDir: "./tests/dashboard",
      use: { ...devices["Desktop Chrome"], storageState: adminState },
    },
    { name: "suites", testDir: "./tests/suites", retries: 0 },
  ],
});
