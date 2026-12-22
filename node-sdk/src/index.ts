// SSDiskDB 1.0 for Node.js, Bun and Deno: a remote client of ssdiskdb-server.
// It has no storage engine, server or dashboard. Embedded mode (opening a
// folder in-process) was dropped in 1.0 (plan decision J-3); 0.x keeps it.
// Browsers use the "browser" entry (browser.ts), which has no gRPC code.
import { Buffer } from "node:buffer";
import { GrpcSSDiskDBClient } from "./grpc/client.ts";
import {
  connectWith, EMBEDDED_MODE_REMOVED, parseConnectionString as parseFor,
  type ConnectionType, type ConnectOptions, type GrpcFactory
} from "./connect.ts";
import type { SSDiskDBClient } from "./types.ts";

export * from "./types.ts";
export * from "./helpers.ts";
export { HttpSSDiskDBClient } from "./http-client.ts";
export { GrpcSSDiskDBClient } from "./grpc/client.ts";
export type { GrpcTlsClientOptions, GrpcClientOptions } from "./grpc/client.ts";
export {
  BROWSER_GRPC_MESSAGE, EMBEDDED_MODE_REMOVED, UPGRADE_GUIDE_URL, redactConnectionString,
  type ConnectionType, type ConnectOptions, type GrpcTlsSettings
} from "./connect.ts";

const toBuffer = (value?: Uint8Array | string) =>
  value === undefined || typeof value === "string" || Buffer.isBuffer(value) ? value as Buffer | string | undefined : Buffer.from(value);

const grpc: GrpcFactory = ({ tls, ...rest }) => new GrpcSSDiskDBClient({
  ...rest,
  tls: tls && { ...tls, rootCert: toBuffer(tls.rootCert), privateKey: toBuffer(tls.privateKey), certChain: toBuffer(tls.certChain) }
});

/**
 * Reads a connection URI: gRPC by default, or the REST API with
 * `type: "http"` or `"https"`. See {@link ConnectOptions.type}.
 */
export function parseConnectionString(uri: string, type?: ConnectionType): ConnectOptions {
  return parseFor(uri, type, "server");
}

/**
 * Connects to an SSDiskDB server and checks the API key. Pass a connection URI
 * (`ssdiskdb://<api-key>@<host>[:port]/<server-id>`, gRPC unless
 * `{ type: "http" | "https" }`), or options with `grpcTarget` or `remoteUrl`.
 */
export function connect(uriOrOptions?: string | ConnectOptions, options?: ConnectOptions): Promise<SSDiskDBClient> {
  return connectWith("server", grpc, uriOrOptions, options);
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
