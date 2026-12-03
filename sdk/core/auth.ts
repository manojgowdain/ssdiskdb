import crypto from "node:crypto";
import type { ConfigStore, ServerRecord } from "./config-store.ts";

/** The SQLite configuration store of a local database client, if it has one. */
export function configOf(client: unknown): ConfigStore | undefined {
  try {
    return (client as any)?.config as ConfigStore | undefined;
  } catch {
    return undefined;
  }
}

/** Server ID that clients send when they claim no identity of their own. */
export const UNCLAIMED_SERVER_ID = "Local";

function sameKey(a: string, b: string): boolean {
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/**
 * Resolves a remote caller to its allowed-server record. A claimed server ID
 * must be registered with this API key. Without a claim (no ID, or "Local"),
 * the caller is identified by its IP address. The returned record's address
 * is the caller's namespace; no remote caller reaches the unscoped keyspace.
 */
export function authenticateRemote(
  client: unknown,
  ip: string,
  serverId: string | undefined,
  apiKey: string | undefined
): ServerRecord | undefined {
  if (!apiKey) return undefined;
  const config = configOf(client);
  if (!config) return undefined;
  const claimed = serverId && serverId !== UNCLAIMED_SERVER_ID ? serverId : undefined;
  const cleanIp = ip.startsWith("::ffff:") ? ip.substring(7) : ip;

  if (claimed) {
    const record = config.getServer(claimed);
    if (record) return record.status === "allowed" && sameKey(record.apiKey, apiKey) ? record : undefined;
  }
  for (const identity of new Set([cleanIp, ip])) {
    if (!identity) continue;
    const record = config.getServer(identity);
    if (!record) continue;
    if (record.status !== "allowed" || !sameKey(record.apiKey, apiKey)) return undefined;
    // An IP-identified caller may name only its own address as its server ID.
    if (claimed && claimed !== record.address) return undefined;
    return record;
  }
  return undefined;
}

/** True when the caller is an allowed remote server; see {@link authenticateRemote}. */
export async function validateApiKey(
  client: unknown,
  ip: string,
  serverId?: string,
  apiKey?: string
): Promise<boolean> {
  return Boolean(authenticateRemote(client, ip, serverId, apiKey));
}
