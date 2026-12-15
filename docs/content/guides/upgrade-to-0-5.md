---
title: "Upgrade Guide: SSDiskDB 0.4 to 0.5 Changes"
description: "What changes when upgrading SSDiskDB from 0.4 to 0.5: the one-time sorted-set index build, tie ordering, the SSDiskDB class, and how to go back to 0.4 safely."
keywords: ["upgrade SSDiskDB","SSDiskDB 0.5 migration","SSDiskDB breaking changes","SSDiskDB sorted set index"]
slug: /guides/upgrade-to-0-5/
sidebar_position: 2
---

0.5 is backward compatible for application code: no method was removed or renamed, and `connect()` works as before.

## What happens on first open {#first-open}

The database builds the new **sorted-set score index** once, in bounded batches, then records `config:format:zset_index_v1`. It takes time proportional to the number of sorted-set members (seconds for millions). If the process stops during the build it simply runs again.

## Behaviour changes {#changes}

| Change | Who notices |
| --- | --- |
| Sorted-set members with **equal scores** now sort by member bytes, as in Redis (`"B"` before `"a"`), instead of `localeCompare`. | Only code that relies on the old order of ties with different case or non-ASCII characters. |
| `hmset` is one atomic write (it used to write field by field). | Nobody, except that a failure no longer leaves part of the fields written. |
| Over RESP, `HSET` returns the number of **new** fields (Redis behaviour), and arguments that are not valid UTF-8 are stored as raw bytes. | Clients that relied on the old count or on mangled binary values. |
| The default export is the `SSDiskDB` class (it still has `.connect`). | Nobody: `import ssdiskdb from …; ssdiskdb.connect()` keeps working. |
| `/health` checks storage and answers 503 when it fails. | Load balancers now see real failures. |

## Going back to 0.4 {#downgrade}

0.4 can open a 0.5 database, but it does not maintain the score index. If you write sorted sets with 0.4 and then return to 0.5, run:

```bash
npx ssdiskdb check --repair --path ./data
```

to rebuild the index before serving range queries. Take a backup before any upgrade: `npx ssdiskdb backup before-upgrade.ssdbak --path ./data`.
