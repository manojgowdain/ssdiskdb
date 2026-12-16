---
title: "Fix 'Connection Refused' Errors in SSDiskDB"
description: "Diagnose SSDiskDB connection refused errors: server not running, wrong port or host, firewall rules, TLS mismatches, locked database folders and API key issues."
keywords: ["SSDiskDB connection refused","gRPC connection error","HTTP database connection troubleshooting","SSDiskDB listener port","why can't my app connect to SSDiskDB","debug refused gRPC connection"]
slug: /troubleshooting/connection-refused/
sidebar_position: 2
---

A connection-refused error usually means the target host/port has no reachable listener. Authentication failures occur after a connection reaches the service and typically return a different error.

## How it works {#how-it-works}

Verify the process started the expected HTTP or gRPC listener, confirm the configured port and bind host, check container port mappings and firewall rules, then confirm the transport and TLS mode match the client configuration.

## Example {#example}

```bash
# Confirm the local dashboard listener responds
curl -i http://127.0.0.1:8971/health

# Start local dashboard and gRPC listeners
npx ssdiskdb start --path ./data --port 8971 --grpc-port 8972
```

## Server exits with "already running" {#locked}

If `ssdiskdb start` exits immediately, another process holds the database folder (LevelDB lock), so no listener starts and clients see "connection refused". Stop the other process or point `--path` to a different folder.

## Server behind HTTPS: "Not Found" or "The server redirected" {#https-redirect}

A server published through a reverse proxy (Nginx, Caddy) that sends `http://` to `https://` must be reached over HTTPS. `ssdiskdb://key@host/server-id` always means plain HTTP, so the proxy answers with a redirect. Before 0.5.1 the Node.js client followed it, and `fetch` turns a redirected POST into a GET without its body: `connect()` succeeded, but every call failed with `RPC server error: Not Found` and the log showed `Heartbeat server error: Not Found`. Since 0.5.1 the client never follows a redirect and `connect()` fails with "The server redirected … connect with ssdiskdb+https://".

Use the HTTPS form of the address:

```bash
SSDISKDB_URL=ssdiskdb+https://<api-key>@db.example.com/<server-id>
```

## API key or server ID rejected {#api-key}

A 403 or "Forbidden" after connecting means the API key and server ID do not match a registered server: run `npx ssdiskdb server list --path <folder>` and use the key printed by `server add`.

## Limitations and trade-offs {#limitations}

The CLI may bind listeners on all interfaces in its start path. Do not solve connectivity by opening a public port without adding appropriate TLS, API authentication, and network restrictions.

## Frequently asked questions {#faq}

### What if the port is open but authentication fails? {#faq-1}

Check the registered server ID and API key; that is an authorization issue rather than a refused TCP connection.

### What if HTTP works but gRPC fails? {#faq-2}

Check the gRPC target port, listener state, client/server TLS settings, and supported protocol configuration.

## Related documentation {#related}

- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [Connect to SSDiskDB Using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
