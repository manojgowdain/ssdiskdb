// SSDiskDB 1.0 in the browser: the REST API over HTTPS (HTTP for a server on
// this computer). Browsers cannot open gRPC connections, so this entry has no
// gRPC code and refuses `type: "grpc"`. Bundlers pick it through the
// package's "browser" condition; it is also `@manojgowdain/ssdiskdb/browser`.
//
// The engine must allow the page's origin: start it with
// `--cors-origins https://your.app` (or SSDISKDB_CORS_ORIGINS).
import {
  connectWith, EMBEDDED_MODE_REMOVED, parseConnectionString as parseFor,
  type ConnectionType, type ConnectOptions
} from "./connect.ts";
import type { SSDiskDBClient } from "./types.ts";

export * from "./types.ts";
export * from "./helpers.ts";
export { HttpSSDiskDBClient } from "./http-client.ts";
export {
  BROWSER_GRPC_MESSAGE, EMBEDDED_MODE_REMOVED, UPGRADE_GUIDE_URL, redactConnectionString,
  type ConnectionType, type ConnectOptions
} from "./connect.ts";

/** Reads a connection URI for the browser: HTTPS by default, HTTP for localhost. */
export function parseConnectionString(uri: string, type?: ConnectionType): ConnectOptions {
  return parseFor(uri, type, "browser");
}

/**
 * Connects to an SSDiskDB server over its REST API and checks the API key:
 * `connect("ssdiskdb://<api-key>@<host>[:port]/<server-id>")` uses HTTPS
 * (HTTP for localhost); `{ type: "http" | "https" }` chooses.
 */
export function connect(uriOrOptions?: string | ConnectOptions, options?: ConnectOptions): Promise<SSDiskDBClient> {
  return connectWith("browser", undefined, uriOrOptions, options);
}

/** The 0.x embedded database class. In 1.0 it only explains what to use instead. */
export class SSDiskDB {
  constructor(..._args: unknown[]) {
    throw new Error(EMBEDDED_MODE_REMOVED);
  }
}

export default SSDiskDB;
