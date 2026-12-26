---
title: "JavaScript API Reference"
description: "Every method of the SSDiskDB client for JavaScript and TypeScript, by data type, with an example and the real answer for each one."
keywords: ["SSDiskDB JavaScript API", "SSDiskDB TypeScript API", "SSDiskDB Node.js methods"]
slug: /api/
sidebar_label: "Overview"
sidebar_position: 1
---

Every method belongs to a [connected client](/api/client/), called `db` here, and returns a promise.

## Data {#data}

| Page | For |
| --- | --- |
| [Strings](/api/strings/) | one value for each key |
| [Counters](/api/counters/) | numbers that many clients change |
| [Keys and expiry](/api/keys/) | deleting, renaming, finding and expiring keys |
| [Hashes](/api/hashes/) | records with fields |
| [Lists](/api/lists/) | items in order |
| [Sets](/api/sets/) | unique items |
| [Sorted sets](/api/sorted-sets/) | items ranked by a score |
| [JSON documents](/api/json/) | reading and changing one part of a document |
| [Streams](/api/streams/) | logs that only grow |
| [Geospatial](/api/geospatial/) | places and distances |
| [Bits](/api/bits/) | flags in little space |
| [Distinct counters](/api/distinct-counters/) | counting each thing once |

## Building blocks {#blocks}

| Page | For |
| --- | --- |
| [Transactions](/api/transactions/) | several changes together |
| [Job queues](/api/queues/) | background work |
| [Topics and Pub/Sub](/api/messaging/) | events and messages |
| [Locks and leaders](/api/locks/) | one worker at a time |
| [Rate limiting](/api/rate-limiting/) | a number of requests for each period |

## Client {#client}

[Connecting, options, errors and closing](/api/client/), and [server statistics](/api/server/).

## Rules for all methods {#rules}

- Times and expiry are in **milliseconds**.
- A key that does not exist gives `undefined`.
- Values can be any JSON value, or bytes.
- A failed call throws an `Error`.

Looking for another language, or for HTTP? The [complete API reference](https://ssdiskdb.manojgowda.in/docs/api/) has them all.
