// Starts the engine and the dashboard once for the "api" and "dashboard" projects,
// creates the admin account, signs in (saved as storageState) and allows the app
// server the API tests use. Returns the teardown. SSDB_E2E_STACK=0 skips it
// (the "suites" project starts its own servers).
import { request } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminState, stateDir, stateFile, type StackState } from "./lib/env.ts";
import { startStack } from "./lib/stack.ts";

export default async function globalSetup(): Promise<() => Promise<void>> {
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  if (process.env.SSDB_E2E_STACK === "0") return async () => {};

  const running = await startStack();
  try {
    // Test-only credentials for a throw-away dashboard in a temporary folder.
    const admin = { username: "e2e-admin", password: "e2e-password-only" };
    const app = { serverId: "e2e-app", apiKey: randomBytes(24).toString("hex") };
    const api = await request.newContext({ baseURL: running.dashboard.url });
    const setup = await api.post("/api/setup", { data: { token: running.dashboard.setupToken, ...admin } });
    if (!setup.ok()) throw new Error(`POST /api/setup: ${setup.status()} ${await setup.text()}`);
    const allowed = await api.post("/api/servers", { data: { address: app.serverId, apiKey: app.apiKey } });
    if (!allowed.ok()) throw new Error(`POST /api/servers: ${allowed.status()} ${await allowed.text()}`);
    await api.storageState({ path: adminState });
    await api.dispose();

    const state: StackState = {
      engine: { http: running.engine.http, grpc: running.engine.grpc, admin: running.engine.admin, resp: running.engine.resp,
        tokenFile: join(running.engine.folder, "admin.token") },
      dashboard: { url: running.dashboard.url, binary: running.dashboard.binary },
      admin,
      app,
    };
    writeFileSync(stateFile, JSON.stringify(state, null, 2));
  } catch (error) {
    await running.stop();
    throw error;
  }
  return () => running.stop();
}
