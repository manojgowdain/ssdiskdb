# Changelog

## 1.0.0 (unreleased)

- The package is a remote client of `ssdiskdb-server` only. The embedded
  LevelDB engine, the servers (HTTP, gRPC, RESP), the dashboard and the
  `ssdiskdb` command-line tool are no longer part of it. Its only
  dependencies are `@grpc/grpc-js` and `@grpc/proto-loader`.
- `connect("./folder")`, `connect({ storagePath })` and `new SSDiskDB()`
  throw an error that explains how to connect to a server instead.
- Removed from the client: `startDashboard`, `startGrpcServer`,
  `startRespServer`, `setCredentials`, `getCredentials`, `getAllKeys`,
  `getAllKeysPage` and `flush`. Every data method keeps its signature.

The 0.x line, with the embedded database, is in `legacy/node-0.x/` of the
repository and stays published on npm.
