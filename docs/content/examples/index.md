---
title: "JavaScript Examples for SSDiskDB"
description: "Complete JavaScript programs for SSDiskDB: caching, sessions, job queues, leaderboards, rate limits, visitors, event logs and transactions."
keywords: ["SSDiskDB examples", "Node.js key-value examples"]
slug: /examples/
sidebar_label: "All examples"
sidebar_position: 0
---

Each page has one complete program and what it prints. All of them were run against a real SSDiskDB 1.0 server.

| I want to | Example |
| --- | --- |
| stop asking my database the same thing | [Cache](/examples/cache/) |
| keep users signed in | [User sessions](/how-to/nodejs/store-user-sessions/) |
| do slow work in the background | [Job queue](/how-to/nodejs/build-a-job-queue/) |
| rank players or products | [Leaderboard](/how-to/nodejs/build-a-leaderboard/) |
| protect my API from too many requests | [Rate limiting](/how-to/nodejs/rate-limit-requests/) |
| count people once | [Unique visitors](/how-to/nodejs/count-unique-visitors/) |
| tell other services what happened | [Event log](/how-to/nodejs/record-an-event-log/) |
| change data without conflicts | [Transactions](/examples/transactions/) |

They read the server's address from `SSDISKDB_URL`; [install](/install/) shows how to set it. They run in Node.js, Bun and Deno.
