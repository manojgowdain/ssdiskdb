---
title: "SSDiskDB Troubleshooting: Common Problems"
description: "Fixes for common SSDiskDB problems: connection refused, TTLs that do not expire as expected, locked database folders, and where to find logs and health status."
keywords: ["SSDiskDB troubleshooting","SSDiskDB connection errors","debug TTL expiration","gRPC setup issues","fix connection refused in SSDiskDB","debug SSDiskDB keys that do not expire"]
slug: /troubleshooting/
---

Start with the exact transport and error, then verify the database path, listener state, TTL unit, credentials, and TLS configuration. A connection error and an authorization denial usually occur at different stages.

## Browse troubleshooting pages {#browse}

- [Fix TTL Not Working or Expiring Too Fast](/troubleshooting/ttl-not-working/): Why an SSDiskDB key does not expire, or expires too soon: seconds versus milliseconds, set clearing a TTL, keepTtl, per-field expiry and checking with pttl.
- [Fix 'Connection Refused' Errors in SSDiskDB](/troubleshooting/connection-refused/): Diagnose SSDiskDB connection refused errors: server not running, wrong port or host, firewall rules, TLS mismatches, locked database folders and API key issues.

## Database folder is locked {#locked}

LevelDB lets one process open a folder. "already running" or a `LEVEL_LOCKED` / "Database failed to open" error means another process has it: stop it, or use that process's server (gRPC, HTTP, or the CLI, which forwards to a running `ssdiskdb start` automatically).

## Logs and health status {#logs}

`ssdiskdb start` logs to standard output (use `journalctl -u ssdiskdb` or `docker compose logs -f`). `npx ssdiskdb health --path <folder>` reports storage, disk space and the TTL worker; `npx ssdiskdb info` adds error counts and latency percentiles.

## How it works {#how-it-works}

Use the TTL guide when a key lifetime looks wrong. For a refused network connection, confirm the listener host/port and network mapping. For an authenticated gRPC connection, also verify the registered identity and certificate trust.

## Limitations and trade-offs {#limitations}

This directory covers common setup-level issues. It is not a remote diagnostic service and does not provide production logs or an audit history.

## Frequently asked questions {#faq}

### What should I check first for `ECONNREFUSED`? {#faq-1}

Confirm the target process is listening at the configured host and port and that the connection is routed to it.

### What should I check if TTL returns `-1`? {#faq-2}

The record exists without expiration; verify the TTL option or call `expire`.

## Related documentation {#related}

- [Troubleshoot SSDiskDB Connection Refused](/troubleshooting/connection-refused/)
- [Troubleshoot TTL Not Working in SSDiskDB](/troubleshooting/ttl-not-working/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
