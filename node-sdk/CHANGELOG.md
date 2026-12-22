# Changelog

## 1.0.0 (unreleased)

- The package is a remote client of `ssdiskdb-server` only. The embedded
  LevelDB engine, the servers (HTTP, gRPC, RESP), the dashboard and the
  `ssdiskdb` command-line tool are no longer part of it. Its only
  dependencies are `@grpc/grpc-js` and `@grpc/proto-loader`.
- `ssdiskdb://<api-key>@<host>/<server-id>` now uses **gRPC** (it meant HTTP
  in 0.x). A host without a port uses TLS on 443, a loopback host with a port
  uses plaintext, and any other host with a port uses TLS; `?tls=true|false`
  overrides. `ssdiskdb+grpc://`, `ssdiskdb+https://` and the new
  `ssdiskdb+http://` keep the 0.x transports. A gRPC connection that reaches
  an HTTP port says so.
- Connection errors name the target and never include the API key;
  `redactConnectionString()` does the same for your own logs.
- `connect("./folder")`, `connect({ storagePath })` and `new SSDiskDB()`
  throw an error that explains how to connect to a server instead, with a
  link to the upgrade guide.
- Removed from the client: `startDashboard`, `startGrpcServer`,
  `startRespServer`, `setCredentials`, `getCredentials`, `getAllKeys`,
  `getAllKeysPage` and `flush`. Every data method keeps its signature.

The 0.x line, with the embedded database, is in `legacy/node-0.x/` of the
repository and stays published on npm.
