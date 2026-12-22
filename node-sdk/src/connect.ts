// connect() and connection URIs, shared by the server entry (index.ts: Node,
// Bun, Deno; gRPC by default) and the browser entry (browser.ts: HTTP only).
// This file imports no transport, so the browser bundle carries no gRPC code.
import { HttpSSDiskDBClient } from "./http-client.ts";
import type { SSDiskDBClient } from "./types.ts";

/** The transport of a connection: gRPC, or the REST API over HTTP or HTTPS. */
export type ConnectionType = "grpc" | "http" | "https";

/** TLS settings of a gRPC connection; `{}` uses the system's trusted roots. */
export interface GrpcTlsSettings {
  rootCert?: Uint8Array | string;
  privateKey?: Uint8Array | string;
  certChain?: Uint8Array | string;
  serverName?: string;
}

export interface ConnectOptions {
  /**
   * The transport for an `ssdiskdb://` URI: "grpc" (the default in Node, Bun
   * and Deno; port 8972), "http" or "https" (the REST API; port 8971). In a
   * browser the default is "https" ("http" for localhost), and "grpc" is
   * refused because browsers cannot open gRPC connections.
   */
  type?: ConnectionType;
  /**
   * "grpc" or "http" (the HTTP transport, POST /api/rpc). Set by the URI and
   * `type`; without a URI, grpcTarget selects gRPC and remoteUrl selects HTTP.
   */
  transport?: "grpc" | "http";
  /** HTTP transport: the engine's base URL, for example http://127.0.0.1:8971. */
  remoteUrl?: string;
  /** gRPC transport: host:port of the engine's gRPC listener. */
  grpcTarget?: string;
  /** gRPC over TLS. `{}` uses the system's trusted roots; omit it for plaintext. */
  grpcTls?: GrpcTlsSettings;
  apiKey?: string;
  serverId?: string;
  /** Deadline of one call in milliseconds. */
  requestTimeoutMs?: number;
  /** @deprecated Client-side encryption was removed. Passing any value throws. */
  encryptionKey?: never;
}

export const REMOVED_ENCRYPTION_MESSAGE =
  "Client-side encryption has been removed from SSDiskDB. Remove encryptionKey and use ssdiskdb:// connection URIs. " +
  "Protect data in transit with TLS and data at rest with disk or volume encryption.";

/** Where the error below sends people. */
export const UPGRADE_GUIDE_URL = "https://ssdiskdb.js.org/guides/upgrade-to-1-0/#node-sdk";

/** Embedded mode is gone in 1.0 (plan J-3): say what to do instead. */
export const EMBEDDED_MODE_REMOVED =
  "SSDiskDB 1.0 is a remote client: it no longer opens a database folder in this process. " +
  "Run ssdiskdb-server and connect with its URL, for example connect(\"ssdiskdb://<api-key>@<host>/<server-id>\"). " +
  `To keep the embedded database, stay on @manojgowdain/ssdiskdb 0.x. Upgrade guide: ${UPGRADE_GUIDE_URL}`;

/** Why a browser cannot use gRPC, and what to use instead. */
export const BROWSER_GRPC_MESSAGE =
  "Browsers cannot open gRPC connections. Use the REST API: connect(uri, { type: \"https\" }) " +
  "(or \"http\" for a server on this computer), with the engine's HTTP port (8971 by default).";

const TYPES: readonly ConnectionType[] = ["grpc", "http", "https"];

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

/** Where connect() runs: server runtimes default to gRPC, browsers to HTTPS. */
export type Platform = "server" | "browser";

/**
 * Reads a connection URI.
 *
 * - `ssdiskdb://<api-key>@<host>[:port]/<server-id>`: the transport comes from
 *   `type`. Without it, gRPC (or in a browser HTTPS, HTTP for localhost).
 *   - gRPC: a host without a port means TLS on 443 (a public ingress). A host
 *     with a port is a direct gRPC endpoint: plaintext on loopback, TLS
 *     anywhere else. `?tls=true|false` overrides either choice.
 *   - `type: "http"` or `"https"`: the REST API at http(s)://<host>[:port].
 * - `ssdiskdb+grpc://…`: gRPC, plaintext unless `?tls=true` (as in 0.x).
 * - `ssdiskdb+http://…`, `ssdiskdb+https://…`: the 0.x HTTP transport.
 *
 * A `type` that disagrees with a `ssdiskdb+…://` alias is an error.
 */
export function parseConnectionString(uri: string, type?: ConnectionType, platform: Platform = "server"): ConnectOptions {
  const fail = (reason: string): never => { throw new Error(`Failed to parse connection URI: ${reason}`); };
  if (/^ssdiskdb(\+grpc)?\+encry:\/\//.test(uri) || /[?&]key=/.test(uri)) fail(REMOVED_ENCRYPTION_MESSAGE);
  if (type !== undefined && !TYPES.includes(type)) fail(`type must be "grpc", "http" or "https", not ${JSON.stringify(type)}`);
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

  const aliasType: ConnectionType | undefined = alias === "" ? undefined : alias.slice(1) as ConnectionType;
  if (type !== undefined && aliasType !== undefined && type !== aliasType) {
    fail(`type "${type}" disagrees with ssdiskdb${alias}://; use ssdiskdb:// with the type, or the alias alone`);
  }
  const chosen = type ?? aliasType ?? (platform === "browser" ? (isLoopback(host) ? "http" : "https") : "grpc");
  if (chosen === "grpc" && platform === "browser") fail(BROWSER_GRPC_MESSAGE);

  if (chosen === "http" || chosen === "https") {
    if (tls !== undefined) fail(`tls is set by the transport: use type "https" or "http"`);
    return { transport: "http", remoteUrl: `${chosen}://${authority}`, apiKey, serverId };
  }
  const grpcTarget = port === undefined && alias === "" ? `${authority}:443` : authority;
  const useTls = tls ?? (alias === "" && !(port !== undefined && isLoopback(host)));
  return { transport: "grpc", grpcTarget, ...(useTls ? { grpcTls: {} } : {}), apiKey, serverId };
}

function hideKey(message: string, apiKey: string): string {
  return apiKey ? message.split(apiKey).join("<redacted>") : message;
}

/** A client the server entry builds for gRPC; the browser entry has none. */
export type GrpcFactory = (settings: {
  target: string; apiKey: string; serverId: string; tls?: GrpcTlsSettings; requestTimeoutMs?: number;
}) => SSDiskDBClient & { handshake(): Promise<unknown> };

/** connect() for one platform. */
export async function connectWith(
  platform: Platform,
  grpc: GrpcFactory | undefined,
  uriOrOptions?: string | ConnectOptions,
  options?: ConnectOptions
): Promise<SSDiskDBClient> {
  for (const supplied of [uriOrOptions, options]) {
    if (supplied && typeof supplied === "object" && (supplied as { encryptionKey?: unknown }).encryptionKey !== undefined) {
      throw new Error(REMOVED_ENCRYPTION_MESSAGE);
    }
    if (supplied && typeof supplied === "object" && ("storagePath" in supplied || "startDashboard" in supplied)) {
      throw new Error(EMBEDDED_MODE_REMOVED);
    }
  }
  let settings: ConnectOptions;
  if (typeof uriOrOptions === "string") {
    if (!isConnectionUri(uriOrOptions)) throw new Error(EMBEDDED_MODE_REMOVED);
    settings = { ...parseConnectionString(uriOrOptions, options?.type, platform), ...options };
  } else {
    settings = { ...uriOrOptions, ...options };
    if (settings.type !== undefined && !TYPES.includes(settings.type)) {
      throw new Error(`type must be "grpc", "http" or "https", not ${JSON.stringify(settings.type)}`);
    }
  }
  const fromType = settings.type === undefined ? undefined : settings.type === "grpc" ? "grpc" : "http";
  if (fromType && settings.transport && fromType !== settings.transport) {
    throw new Error(`type "${settings.type}" disagrees with transport "${settings.transport}"`);
  }
  const transport = settings.transport ?? fromType ?? (settings.grpcTarget ? "grpc" : settings.remoteUrl ? "http" : undefined);
  if (!transport) {
    throw new Error("Pass a connection URI (ssdiskdb://<api-key>@<host>/<server-id>), or options with grpcTarget or remoteUrl");
  }
  if (transport === "grpc" && (platform === "browser" || !grpc)) throw new Error(BROWSER_GRPC_MESSAGE);
  const apiKey = settings.apiKey ?? "";
  if (!apiKey) throw new Error("apiKey is required to connect");
  const serverId = settings.serverId || "Local";

  let client: SSDiskDBClient & { handshake(): Promise<unknown> };
  let where: string;
  if (transport === "grpc") {
    if (!settings.grpcTarget) throw new Error("grpcTarget is required for the gRPC transport");
    where = settings.grpcTarget;
    client = grpc!({ target: settings.grpcTarget, apiKey, serverId, tls: settings.grpcTls, requestTimeoutMs: settings.requestTimeoutMs });
  } else {
    if (!settings.remoteUrl) throw new Error("remoteUrl is required for the HTTP transport");
    where = settings.remoteUrl;
    client = new HttpSSDiskDBClient(settings.remoteUrl, apiKey, serverId, settings.requestTimeoutMs);
  }
  try {
    await client.handshake();
    return client;
  } catch (error) {
    await client.close().catch(() => undefined);
    const reason = hideKey(String((error as { message?: string })?.message ?? error), apiKey).trim();
    // A 0.x URI such as ssdiskdb://…@host:8971/app now speaks gRPC to the HTTP
    // port, which answers with a plain HTTP status instead of a gRPC one.
    const hint = transport === "grpc" && /HTTP status code/i.test(reason)
      ? " This looks like an HTTP port: in SSDiskDB 1.0, ssdiskdb:// URIs use gRPC (engine port 8972). " +
        "Use the gRPC port, or connect(uri, { type: \"http\" }) (or ssdiskdb+http://) to keep the HTTP transport."
      : "";
    throw new Error(`Could not connect to SSDiskDB at ${hideKey(where, apiKey)} (${transport}${transport === "grpc" && settings.grpcTls ? ", TLS" : ""}): ${reason}.${hint}`);
  }
}
