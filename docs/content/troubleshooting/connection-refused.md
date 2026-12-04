---
title: "Troubleshoot SSDiskDB Connection Refused"
description: "Diagnose refused SSDiskDB HTTP or gRPC connections by checking listener startup, host and port, container mapping, credentials, and TLS configuration."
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
