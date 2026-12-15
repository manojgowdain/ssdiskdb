---
title: "Bitmaps and Bit Operations in SSDiskDB"
description: "Use SSDiskDB bitmaps with setbit, getbit, bitcount, bitop and bitfield for flags and daily-active-user tracking, with offset limits and Redis differences."
keywords: ["SSDiskDB bit operations","Node.js bitmap storage","setbit getbit bitcount","JavaScript bitfield API","use setbit in SSDiskDB","read a bitfield offset with Node.js"]
slug: /features/bit-operations/
sidebar_position: 11
---

The local and HTTP APIs include `setbit`, `getbit`, `bitcount`, `bitop`, and a limited `bitfield` method. Bitmap-like records share String storage.

## How it works {#how-it-works}

Bit methods operate on bit offsets in the encoded value. `bitfield` currently accepts `GET`, `SET`, and `INCRBY` operations on offsets; `bitop` supports AND, OR, and XOR across supported source keys.

## Example {#example}

```js
await db.setbit("flags", 4, 1);
const enabled = await db.getbit("flags", 4);
const count = await db.bitcount("flags");
```

## Limitations and trade-offs {#limitations}

This is not Redis bitfield compatibility: integer widths, signedness, overflow rules, and complete command options are absent. The methods are not in the gRPC or RESP command surface.

## Frequently asked questions {#faq}

### Are bitmaps a distinct key type in the explorer? {#faq-1}

Bitmap-like records use String storage and are reported as Strings.

### Does `bitfield` support signed integer encodings? {#faq-2}

No. Only the documented limited GET, SET, and INCRBY offset operations are implemented.

## Related documentation {#related}

- [String Key-Value API in SSDiskDB](/features/strings/)
- [SSDiskDB API Reference](/api/)
- [SSDiskDB Protocols](/protocols/)
