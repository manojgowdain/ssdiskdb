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
  /**
   * "grpc" (the default for ssdiskdb:// URIs) or "http" (the 0.x HTTP
   * transport, POST /api/rpc). Without it, grpcTarget selects gRPC and
   * remoteUrl selects HTTP.
   */
  transport?: "grpc" | "http";
  /** HTTP transport: the engine's base URL, for example http://127.0.0.1:8971. */
  remoteUrl?: string;
  /** gRPC transport: host:port of the engine's gRPC listener. */
  grpcTarget?: string;
  /** gRPC over TLS. `{}` uses the system's trusted roots; omit it for plaintext. */
  grpcTls?: GrpcTlsClientOptions;
  apiKey?: string;
  serverId?: string;
  /** Deadline of one call in milliseconds. */
  requestTimeoutMs?: number;
  /** @deprecated Client-side encryption was removed. Passing any value throws. */
  encryptionKey?: never;
}

const REMOVED_ENCRYPTION_MESSAGE =
  "Client-side encryption has been removed from SSDiskDB. Remove encryptionKey and use ssdiskdb:// connection URIs. " +
  "Protect data in transit with TLS and data at rest with disk or volume encryption.";

/** Where the error below sends people. */
export const UPGRADE_GUIDE_URL = "https://ssdiskdb.js.org/guides/upgrade-to-1-0/#node-sdk";

/** Embedded mode is gone in 1.0 (plan J-3): say what to do instead. */
export const EMBEDDED_MODE_REMOVED =
  "SSDiskDB 1.0 is a remote client: it no longer opens a database folder in this process. " +
  "Run ssdiskdb-server and connect with its URL, for example connect(\"ssdiskdb://<api-key>@<host>/<server-id>\"). " +
  `To keep the embedded database, stay on @manojgowdain/ssdiskdb 0.x. Upgrade guide: ${UPGRADE_GUIDE_URL}`;

function isConnectionUri(value: string): boolean {
  return /^ssdiskdb(\+[a-z]+)*:\/\//.test(value);
}

/** The URI with its API key replaced, for logs and error messages. */
export function redactConnectionString(uri: string): string {
  return uri.replace(/^(ssdiskdb(?:\+[a-z]+)*:\/\/)[^@/]+@/, "$1<redacted>@");
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/**
 * Reads a connection URI.
 *
 * - `ssdiskdb://<api-key>@<host>/<server-id>`: gRPC. A host without a port
 *   means TLS on 443 (a public ingress). A host with a port is a direct gRPC
 *   endpoint: plaintext on loopback, TLS anywhere else. `?tls=true|false`
 *   overrides either choice.
 * - `ssdiskdb+grpc://…`: gRPC, plaintext unless `?tls=true` (as in 0.x).
 * - `ssdiskdb+http://…`, `ssdiskdb+https://…`: the 0.x HTTP transport.
 */
export function parseConnectionString(uri: string): ConnectOptions {
  const fail = (reason: string): never => { throw new Error(`Failed to parse connection URI: ${reason}`); };
  if (/^ssdiskdb(\+grpc)?\+encry:\/\//.test(uri) || /[?&]key=/.test(uri)) fail(REMOVED_ENCRYPTION_MESSAGE);
  const match = uri.match(/^ssdiskdb(\+grpc|\+http|\+https)?:\/\/([^@/?#]+)@([^/?#]+)\/([^/?#]+)(?:\?([^#]*))?$/);
  if (!match) return fail("expected ssdiskdb://<api-key>@<host>/<server-id>");
  const [, alias = "", apiKey, authority, serverId, query = ""] = match;
  const hostPort = authority.match(/^(\[[0-9a-fA-F:.]+\]|[^:[\]]+)(?::(\d+))?$/);
  if (!hostPort) return fail("the host is not valid");
  const [, host, port] = hostPort;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) fail(`port ${port} is out of range`);

  let tls: boolean | undefined;
  for (const [name, value] of new URLSearchParams(query)) {
    if (name !== "tls") fail(`unknown option "${name}" (the only option is tls)`);
    if (/^(true|1)$/.test(value)) tls = true;
    else if (/^(false|0)$/.test(value)) tls = false;
    else fail("tls must be true or false");
  }

  if (alias === "+http" || alias === "+https") {
    if (tls !== undefined) fail(`tls is set by the scheme: use ssdiskdb+https:// or ssdiskdb+http://`);
    return { transport: "http", remoteUrl: `${alias === "+https" ? "https" : "http"}://${authority}`, apiKey, serverId };
  }
  const grpcTarget = port === undefined && alias === "" ? `${authority}:443` : authority;
  const useTls = tls ?? (alias === "" && !(port !== undefined && isLoopback(host)));
  return { transport: "grpc", grpcTarget, ...(useTls ? { grpcTls: {} } : {}), apiKey, serverId };
}

function hideKey(message: string, apiKey: string): string {
  return apiKey ? message.split(apiKey).join("<redacted>") : message;
}

/**
 * Connects to an SSDiskDB server and checks the API key. Pass a connection URI
 * (`ssdiskdb://<api-key>@<host>/<server-id>`, gRPC by default) or options with
 * `grpcTarget` or `remoteUrl`.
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
    settings = { ...uriOrOptions, ...options };
  }
  const transport = settings.transport ?? (settings.grpcTarget ? "grpc" : settings.remoteUrl ? "http" : undefined);
  if (!transport) {
    throw new Error("Pass a connection URI (ssdiskdb://<api-key>@<host>/<server-id>), or options with grpcTarget or remoteUrl");
  }
  const apiKey = settings.apiKey ?? "";
  if (!apiKey) throw new Error("apiKey is required to connect");
  const serverId = settings.serverId || "Local";

  let client: GrpcSSDiskDBClient | HttpSSDiskDBClient;
  let where: string;
  if (transport === "grpc") {
    if (!settings.grpcTarget) throw new Error("grpcTarget is required for the gRPC transport");
    where = settings.grpcTarget;
    client = new GrpcSSDiskDBClient({
      target: settings.grpcTarget,
      apiKey,
      serverId,
      tls: settings.grpcTls,
      requestTimeoutMs: settings.requestTimeoutMs
    });
  } else {
    if (!settings.remoteUrl) throw new Error("remoteUrl is required for the HTTP transport");
    where = settings.remoteUrl;
    client = new HttpSSDiskDBClient(settings.remoteUrl, apiKey, serverId, settings.requestTimeoutMs);
  }
  try {
    await client.handshake();
    return client;
  } catch (error: any) {
    await client.close().catch(() => undefined);
    const reason = hideKey(String(error?.message ?? error), apiKey).trim();
    // A 0.x URI such as ssdiskdb://…@host:8971/app now speaks gRPC to the HTTP
    // port, which answers with a plain HTTP status instead of a gRPC one.
    const hint = transport === "grpc" && /HTTP status code/i.test(reason)
      ? " This looks like an HTTP port: in SSDiskDB 1.0, ssdiskdb:// URIs use gRPC (engine port 8972). " +
        "Use the gRPC port, or ssdiskdb+http:// to keep the HTTP transport."
      : "";
    throw new Error(`Could not connect to SSDiskDB at ${hideKey(where, apiKey)} (${transport}${transport === "grpc" && settings.grpcTls ? ", TLS" : ""}): ${reason}.${hint}`);
  }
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
