# CLI and Dashboard Parity

This matrix compares the current shipped CLI and dashboard. “Partial” means
that access exists but not through a dedicated or complete feature interface.
It does not imply Redis semantic compatibility.

| Capability | CLI | Dashboard | Notes |
|---|---|---|---|
| Local String get/set/delete | `db call` | Add Key, Data Operations | Dashboard page listing is cursor-paginated. |
| Hash methods | `db call` | Add Key for fields; Data Operations for all methods | Direct Delete removes one field. |
| Sorted Set methods | `db call` | Add Key for members; Data Operations for all methods | Direct Delete removes one member. |
| Lists and Sets | `db call` | Data Operations | No dedicated list/set editor or whole-container delete. |
| Bitmap and BITFIELD | `db call` | Data Operations | BITFIELD semantics are per-bit and not Redis-compatible. |
| Exact-member `pf*` API | `db call` | Data Operations | Exact serialized members, not probabilistic HyperLogLog. |
| Geospatial / Streams / JSON | `db call` | Data Operations | Basic methods only; no dedicated visual editors. |
| TTL | `ttl`, `expire`, `persist`; `db call` | Data Operations | TTL command forms are local-only; generic calls can use HTTP where available. |
| Key listing and search | `db call getAllKeysPage`; `db methods` | Cache Keys | Dashboard uses bounded pages, search, type, and namespace filters. |
| Runtime counters | `db call stats` | Database reads/writes card; `stats` operation | Metrics are process-wide counters, not a full monitoring system. |
| Remote HTTP access | `db call --remote ...` | Remote Console | HTTP RPC uses the registered server namespace and API key. |
| Remote gRPC access | `db call --grpc ...` | Remote Console | gRPC runs the whole catalog except transactions and Pub/Sub. |
| Allowed-server management | `server add/remove/list` | Allowed Servers tab | Block/unblock and key reissue are dashboard-only. |
| Sub-account management | `subaccount create/remove/list` | Sub-accounts tab | Both require local admin authorization; CLI prompts for the admin password. |
| Full flush | `db call flush/flushall --yes` | Flush Cache | Dashboard enforces admin role; remote namespace flush affects only that namespace. |
| RESP server startup | `start --resp-*` | Not managed | RESP listener is optional, RESP2-only, and closed by default. |
| Transactions and Pub/Sub | Not exposed by `db call` | Not exposed by Data Operations | Local transaction behavior is experimental; Pub/Sub is in-process only. |
| Health / readiness | No CLI command | No health dashboard panel | Use `GET /health`; it is a liveness response, not readiness or dependency monitoring. |
| Backup, restore, export, import | `backup`, `verify`, `restore`, `export`, `import` | Not in the UI | Run from the CLI or the native API. |
| Health, integrity, compaction, read-only | `health`, `check`, `compact`, `readonly`, `repair` | Overview counters only; `/health`, `/metrics` endpoints | |
| Redis migration | `migrate commands\|redis\|verify` | Not in the UI | |
| Clustering, replication | Unsupported | Unsupported | Design only. |

The CLI's `db methods` catalog covers local API methods. Over gRPC and HTTP RPC
every catalog method is available except transactions and Pub/Sub, which return
the client's explicit unsupported-method error.
