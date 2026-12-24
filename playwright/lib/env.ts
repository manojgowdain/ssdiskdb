// What global-setup.ts wrote: addresses, keys and credentials of the running stack.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./stack.ts";

export const stateDir = join(root, "playwright", ".state");
export const stateFile = join(stateDir, "stack.json");
export const adminState = join(stateDir, "admin.json");

export interface StackState {
  engine: { http: string; grpc: string; admin: string; resp: number; tokenFile: string };
  dashboard: { url: string; binary: string };
  admin: { username: string; password: string };
  app: { serverId: string; apiKey: string };
}

// Before global setup has run (e.g. `playwright test --list`) a placeholder is returned
// so the test files load; no request reaches it.
const placeholder: StackState = {
  engine: { http: "http://127.0.0.1:9", grpc: "127.0.0.1:9", admin: "127.0.0.1:9", resp: 9, tokenFile: "" },
  dashboard: { url: "http://127.0.0.1:9", binary: "" },
  admin: { username: "", password: "" },
  app: { serverId: "", apiKey: "" },
};
let cached: StackState | undefined;
export function stack(): StackState {
  if (!cached && existsSync(stateFile)) cached = JSON.parse(readFileSync(stateFile, "utf8")) as StackState;
  return cached ?? placeholder;
}

/** Headers an application sends to the engine's HTTP API. */
export function appHeaders(): Record<string, string> {
  const { app } = stack();
  return { "X-Server-Id": app.serverId, "X-API-Key": app.apiKey };
}
