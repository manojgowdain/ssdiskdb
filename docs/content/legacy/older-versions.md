---
title: "Upgrade SSDiskDB 0.3 or 0.4 to 0.5"
description: "Move a Node.js app from SSDiskDB 0.3 or 0.4 to 0.5: back up first, what the first start changes in your folder, what behaves differently, and old encryption."
keywords: ["SSDiskDB 0.3 upgrade", "SSDiskDB 0.4 to 0.5", "LegacyEncryptedValueError"]
slug: /legacy/older-versions/
sidebar_label: "From 0.3 or 0.4"
sidebar_position: 8
---

1. Stop your program and copy the database folder. You need the copy to go back.
2. Install 0.5 and start your program:

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

The first start updates the folder once.

## From 0.4 {#from-0-4}

Sorted sets get an index, so the first start can take longer. Your code does not need changes. Two members with the same score may now come in another order: capital letters come first.

0.4 can still open the folder afterwards, but it does not keep the index up to date. If you go back and later return to 0.5, run `npx ssdiskdb check --repair --path ./data`.

## From 0.3 {#from-0-3}

After the first start, 0.3 can no longer use the folder correctly. To go back, use your copy.

| | 0.3 | Now |
| --- | --- | --- |
| `del` | only strings, always `1` | any type; `0` if there was no key |
| `exists`, `expire`, `ttl`, `persist`, `rename`, `keys`, `dbsize` | only strings | any type |
| `incr` on something that is not a whole number | counted from 0 | an error |
| Default login `manoj` | existed | removed: [create an account](/legacy/dashboard/#account) |
| Applications without a name | saw all keys | see only the keys of their IP address |

In 0.3, a hash named `a:b` with the field `c` looked the same as a hash `a` with the field `b:c`. The first start decides at the last `:` and lists those keys in `ssdiskdb-migration-field-keys.json` in the database folder. Check that file if your hash or sorted set names contain `:`.

## Values encrypted by 0.3 {#encryption}

The `encryptionKey` option is gone, and reading such a value throws `LegacyEncryptedValueError`. Before you upgrade, read the values with 0.3 and your key, and write them again without encryption. To protect the data now, encrypt the disk.

## Then to 1.0 {#next}

[Upgrade from 0.5 to 1.0](/guides/upgrade-to-1-0/) has the steps.
