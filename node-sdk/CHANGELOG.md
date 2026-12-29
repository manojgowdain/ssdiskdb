# Changelog

## 1.0.2

- README: queues, locks, topics, leader election and Pub/Sub. No code changes.

## 1.0.1

- `multi`, `exec`, `discard`, `watch`, `unwatch`, `pubsubChannels` and `pubsubNumsub`
  never worked in this client. They are now marked as deprecated, and their
  error says what to use instead: `atomic()`, or a Redis library.

## 1.0.0

- Job queues, event topics, locks and leader election: `db.queue(name)`
  (`add`, `process(fn, { concurrency })`, ...), `db.topic(name)` (`publish`,
  `replay`, `group(name).consume(fn)`), `db.lock(name)`, `db.withLock(name, fn)`
  and `db.electLeader(group)`. `db.call(operation, ...args)` runs any server
  operation. `publish`, `subscribe`, `psubscribe` and the new `request` work
  over gRPC and HTTP (they threw in earlier 1.0 builds).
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
