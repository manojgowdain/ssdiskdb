import crypto from "node:crypto";
import http from "node:http";
import { setImmediate } from "node:timers";
import type { ConfigStore, ControlEndpoint } from "./config-store.ts";
import { callAdminOperation, callOperation, statusForError, transportTarget } from "./service.ts";
import { fromWire, toWire } from "./wire-json.ts";

/**
 * Loopback-only channel that lets the CLI run data operations against a
 * database that is already open in another process (`ssdiskdb start`).
 *
 * The running server publishes its port and a random token in the database's
 * SQLite configuration file. Only a process that can read that file can call
 * the channel, which matches the access needed to open the database directly.
 */
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const TOKEN_HEADER = "x-ssdiskdb-control-token";

export interface ControlServerHandle {
  endpoint: ControlEndpoint;
  close(): Promise<void>;
}

function tokensMatch(expected: string, supplied: unknown): boolean {
  if (typeof supplied !== "string") return false;
  const a = crypto.createHash("sha256").update(expected).digest();
  const b = crypto.createHash("sha256").update(supplied).digest();
  return crypto.timingSafeEqual(a, b);
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function startControlServer(database: any, config: ConfigStore): Promise<ControlServerHandle> {
  const token = crypto.randomBytes(32).toString("base64url");
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/call") return send(res, 404, { error: "Not found" });
    if (!tokensMatch(token, req.headers[TOKEN_HEADER])) return send(res, 403, { error: "Invalid control token" });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        send(res, 413, { error: "Request body is too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", async () => {
      if (res.headersSent) return;
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        // `ssdiskdb service stop` where the OS has no graceful signal (Windows): run the CLI's own SIGTERM handler.
        if (payload.admin === true && payload.method === "shutdown") {
          if (process.listenerCount("SIGTERM") === 0) return send(res, 400, { error: "This process does not accept a shutdown request" });
          res.once("finish", () => setImmediate(() => process.emit("SIGTERM")));
          return send(res, 200, { result: true });
        }
        const result = payload.admin === true
          ? await callAdminOperation(database, payload.method, fromWire(payload.args), payload.confirmed === true)
          : await callOperation(transportTarget(database), payload.method, fromWire(payload.args), {
            requireConfirmation: true,
            confirmed: payload.confirmed === true
          });
        send(res, 200, { result: toWire(result) });
      } catch (error: any) {
        send(res, statusForError(error), { error: error?.message ?? String(error) });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const endpoint: ControlEndpoint = { pid: process.pid, host: "127.0.0.1", port, token, startedAt: Date.now() };
  config.setControlEndpoint(endpoint);
  return {
    endpoint,
    close: () => new Promise<void>((resolve) => {
      try { config.clearControlEndpoint(token); } catch { /* config may already be closed */ }
      server.close(() => resolve());
      server.closeAllConnections?.();
    })
  };
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    return error?.code === "EPERM";
  }
}

/** Runs one data operation through a running server's control channel. */
export async function callControl(endpoint: ControlEndpoint, method: string, args: unknown[], confirmed = false, admin = false): Promise<unknown> {
  const response = await fetch(`http://${endpoint.host}:${endpoint.port}/call`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOKEN_HEADER]: endpoint.token },
    body: JSON.stringify({ method, args: toWire(args), confirmed, admin })
  });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Control call failed with HTTP ${response.status}`);
  return fromWire(body.result);
}

/** True when a LevelDB open failed because another process holds the folder lock. */
export function isLevelLockedError(error: any): boolean {
  return error?.code === "LEVEL_LOCKED" || error?.cause?.code === "LEVEL_LOCKED";
}

import { Buffer } from "node:buffer";
