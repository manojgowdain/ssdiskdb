---
title: "Batch Operations in SSDiskDB"
description: "Group supported SSDiskDB set and delete operations into a LevelDB batch, reduce request overhead, and understand atomicity and transport limits."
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

The batch API is not a general transaction engine across every collection family. `MULTI/EXEC` and `WATCH` are local and experimental, and `exec` is not an atomic Redis transaction. Check the selected transport's supported methods and limits.

## Frequently asked questions {#faq}

### Are batch changes committed through LevelDB? {#faq-1}

The supported batch operations are submitted through a LevelDB batch.

### Does `batch` provide Redis transaction semantics? {#faq-2}

No. The batch API and the experimental local transaction methods are distinct, and SSDiskDB does not claim Redis transaction compatibility.

## Related documentation {#related}

- [SSDiskDB API Reference](/api/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB Architecture](/architecture/)
- [Connect to SSDiskDB Using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
