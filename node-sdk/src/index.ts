// SSDiskDB 1.0 for Node.js, Bun and Deno: a remote client of ssdiskdb-server.
// It has no storage engine, server or dashboard. Embedded mode (opening a
// folder in-process) was dropped in 1.0 (plan decision J-3); 0.x keeps it.
import { HttpSSDiskDBClient } from "./http-client.ts";
import { GrpcSSDiskDBClient, type GrpcTlsClientOptions } from "./grpc/client.ts";
import type { SSDiskDBClient } from "./types.ts";

export * from "./types.ts";
export { HttpSSDiskDBClient } from "./http-client.ts";
export { GrpcSSDiskDBClient } from "./grpc/client.ts";
export type { GrpcTlsClientOptions, GrpcClientOptions } from "./grpc/client.ts";

export interface ConnectOptions {
  /** HTTP transport: the engine's base URL, for example http://127.0.0.1:8971. */
  remoteUrl?: string;
  /** gRPC transport: host:port of the engine's gRPC listener. */
  grpcTarget?: string;
  grpcTls?: GrpcTlsClientOptions;
  apiKey?: string;
  serverId?: string;
  /** Deadline of one call in milliseconds. */
  requestTimeoutMs?: number;
  /** @deprecated Client-side encryption was removed. Passing any value throws. */
  encryptionKey?: never;
}

const REMOVED_ENCRYPTION_MESSAGE =
  "Client-side encryption has been removed from SSDiskDB. Remove encryptionKey and use ssdiskdb:// or ssdiskdb+grpc:// " +
  "connection URIs. Protect data in transit with TLS and data at rest with disk or volume encryption.";

/** Embedded mode is gone in 1.0: say what to do instead. */
export const EMBEDDED_MODE_REMOVED =
  "SSDiskDB 1.0 is a remote client: it no longer opens a database folder in this process. " +
  "Run ssdiskdb-server and connect with its URL, for example connect(\"ssdiskdb://<api-key>@<host>/<server-id>\"). " +
  "To keep the embedded database, stay on @manojgowdain/ssdiskdb 0.x.";

function isConnectionUri(value: string): boolean {
  return /^ssdiskdb(\+grpc|\+https)?(\+encry)?:\/\//.test(value);
}

export function parseConnectionString(uri: string): ConnectOptions {
  if (/^ssdiskdb(\+grpc)?\+encry:\/\//.test(uri) || /[?&]key=/.test(uri)) {
    throw new Error(`Failed to parse connection URI: ${REMOVED_ENCRYPTION_MESSAGE}`);
  }
  try {
    const grpcMatch = uri.match(/^ssdiskdb\+grpc:\/\/([^@]+)@([^/]+)\/([^?#]+)$/);
    if (grpcMatch) {
      return { grpcTarget: grpcMatch[2], apiKey: grpcMatch[1], serverId: grpcMatch[3] };
    }
    const match = uri.match(/^ssdiskdb(?:\+https)?:\/\/([^@]+)@([^/]+)\/([^?#]+)$/);
    if (!match) {
      throw new Error("Invalid connection URI format");
    }
    return {
      remoteUrl: `${uri.startsWith("ssdiskdb+https:") ? "https" : "http"}://${match[2]}`,
      apiKey: match[1],
      serverId: match[3]
    };
  } catch (e: any) {
    throw new Error(`Failed to parse connection URI: ${e.message}`);
  }
}

/**
 * Connects to an SSDiskDB server and checks the API key. Pass a connection URI
 * (`ssdiskdb://<api-key>@<host>/<server-id>`, `ssdiskdb+https://…`,
 * `ssdiskdb+grpc://…`) or options with `remoteUrl` or `grpcTarget`.
 */
export async function connect(uriOrOptions?: string | ConnectOptions, options?: ConnectOptions): Promise<SSDiskDBClient> {
  for (const supplied of [uriOrOptions, options]) {
    if (supplied && typeof supplied === "object" && (supplied as any).encryptionKey !== undefined) {
      throw new Error(REMOVED_ENCRYPTION_MESSAGE);
    }
    if (supplied && typeof supplied === "object" && ("storagePath" in supplied || "startDashboard" in supplied)) {
      throw new Error(EMBEDDED_MODE_REMOVED);
    }
  }
  let settings: ConnectOptions;
  if (typeof uriOrOptions === "string") {
    if (!isConnectionUri(uriOrOptions)) throw new Error(EMBEDDED_MODE_REMOVED);
    settings = { ...parseConnectionString(uriOrOptions), ...options };
  } else {
    settings = { ...uriOrOptions };
  }
  const serverId = settings.serverId || "Local";

  if (settings.grpcTarget) {
    if (!settings.apiKey) throw new Error("apiKey is required for gRPC connections");
    const client = new GrpcSSDiskDBClient({
      target: settings.grpcTarget,
      apiKey: settings.apiKey,
      serverId,
      tls: settings.grpcTls,
      requestTimeoutMs: settings.requestTimeoutMs
    });
    await client.handshake();
    return client;
  }
  if (settings.remoteUrl) {
    if (!settings.apiKey) throw new Error("apiKey is required for remote connections");
    const client = new HttpSSDiskDBClient(settings.remoteUrl, settings.apiKey, serverId, settings.requestTimeoutMs);
    await client.handshake();
    return client;
  }
  throw new Error("Pass a connection URI (ssdiskdb://<api-key>@<host>/<server-id>), or options with remoteUrl or grpcTarget");
}

/** The 0.x embedded database class. In 1.0 it only explains what to use instead. */
export class SSDiskDB {
  constructor(..._args: unknown[]) {
    throw new Error(EMBEDDED_MODE_REMOVED);
  }
}

// As in 0.x, the default export is the SSDiskDB class, so `new SSDiskDB()`
// written for 0.x reaches the explanation above.
export default SSDiskDB;
