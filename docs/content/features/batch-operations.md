---
title: "Batch Writes, mget and mset in SSDiskDB"
description: "Read and write many keys at once in SSDiskDB with mget, mset, msetnx, mdelete and batch: one LevelDB batch per call, all or nothing, fewer round trips."
keywords: ["SSDiskDB batch operations","LevelDB batch writes","Node.js bulk database operations","SSDiskDB mset mdelete","batch writes in SSDiskDB","bulk set and delete with LevelDB"]
slug: /features/batch-operations/
sidebar_position: 5
---

SSDiskDB offers bulk helpers and a `batch` API for supported String set/delete operations. A batch can reduce per-operation overhead and is committed through LevelDB's batch mechanism.

## How it works {#how-it-works}

Build a list of set and delete records, then pass it to `db.batch`. Use `mset`, `mget`, or `mdelete` when their simpler String-oriented behavior fits. Remote gRPC requests have a configurable operation-count ceiling.

## Example {#example}

```js
await db.batch([
  { type: "set", key: "job:1", value: { state: "queued" } },
  { type: "delete", key: "job:old" },
]);
```

## Limitations and trade-offs {#limitations}

The batch API is not a general transaction engine across every collection family. `MULTI/EXEC` is local and not atomic; for conditional all-or-nothing writes across keys use [`atomic()`](/features/transactions/). Check the selected transport's supported methods and limits.

## Frequently asked questions {#faq}

### Are batch changes committed through LevelDB? {#faq-1}

The supported batch operations are submitted through a LevelDB batch.

### Does `batch` provide Redis transaction semantics? {#faq-2}

No. `batch` applies unconditional writes in one LevelDB batch; [`atomic()`](/features/transactions/) adds conditions; MULTI/EXEC is a separate, non-atomic API.

## Related documentation {#related}

- [SSDiskDB API Reference](/api/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB Architecture](/architecture/)
- [Connect to SSDiskDB Using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
