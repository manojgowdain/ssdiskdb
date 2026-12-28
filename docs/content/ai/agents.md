---
title: "AI Agents in Node.js: Checkpoints and Recovery"
description: "Build AI agents in Node.js that recover: checkpoints and stored tool results in SSDiskDB, a lock for each run, and messages between several agents."
keywords: ["AI agent Node.js","AI agent checkpointing","agent crash recovery","multi-agent JavaScript"]
slug: /ai/agents/
sidebar_label: "Agents"
sidebar_position: 3
---

An agent that stops at step 9 should not start again at step 1.

## A coding agent that continues {#checkpoint}

```mermaid
flowchart TD
    L[Take the lock for the run] --> C[Load the checkpoint]
    C --> D[LLM chooses an action]
    D --> T[Run the tool, save its result]
    T --> S[(Save the checkpoint)]
    S --> F{Finished?}
    F -->|no| D
    T -.->|crash| L
```

`chooseAction` stands in for the model and `runTool` for real tools. The program stops itself after the tests ran, before the checkpoint is saved.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);
let toolRuns = 0;

async function chooseAction(done) { // your model decides from what was done
  return ["read main.js", "edit main.js", "run tests", "finish"][done.length];
}
async function runTool(action) { // your tools, in a sandbox
  toolRuns++;
  return action === "run tests" ? "3 passed" : "ok";
}

async function runAgent(runId, { stopAfter } = {}) {
  const key = `ai:run:${runId}:checkpoint`;
  return db.withLock(`run:${runId}`, async () => {
    const state = (await db.get(key)) ?? { done: [] };
    console.log(`start at step ${state.done.length + 1}`);
    for (let action; (action = await chooseAction(state.done)) !== "finish";) {
      const step = state.done.length + 1;
      const resultKey = `ai:run:${runId}:tool:${step}`;
      let result = await db.get(resultKey);
      if (result?.action !== action) {
        result = { action, output: await runTool(action) };
        await db.set(resultKey, result);
      }
      if (step === stopAfter) throw new Error("the worker was stopped");
      state.done.push(result);
      await db.set(key, state);
    }
    return state.done;
  });
}

await runAgent("fix-42", { stopAfter: 3 }).catch((error) => console.log(error.message));
const done = await runAgent("fix-42");
console.log(done.map(({ action, output }) => `${action}: ${output}`).join(", "));
console.log("tools run:", toolRuns);
await db.close();
```

```text output
start at step 1
the worker was stopped
start at step 3
read main.js: ok, edit main.js: ok, run tests: 3 passed
tools run: 3
```

The result of a tool is saved **before** the checkpoint, so the tests did not run twice. The lock stops a second worker from continuing a run that is still alive.

For actions that must not happen twice, such as opening a pull request, let the tool check first whether it was done: a machine can die between the action and the save.

## Agents that work together {#together}

| You need | Use |
| --- | --- |
| Work that exactly one agent takes | a [queue](/api/queues/) |
| Messages that must arrive | a [topic](/api/messaging/#topic) with a group for each agent |
| Live progress | [`publish` and `subscribe`](/api/messaging/#publish) |
| A common notebook | a [hash](/api/hashes/), with one field for each fact |

Three researchers work at the same time, and the last one starts the editor:

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);
const research = db.queue("research"), edit = db.queue("edit");
const findings = "ai:team:t1:findings", left = "ai:team:t1:left";

const researchers = research.process(async ({ data: { part } }) => {
  const finding = `${part} of Hampi`; // your model works here
  // Save the finding and count down together, once, even if this job runs twice
  await db.atomic({
    checks: [{ key: findings, field: part, exists: false }],
    operations: [{ type: "hset", key: findings, field: part, value: finding }, { type: "incr", key: left, by: -1 }]
  });
  if ((await db.get(left)) === 0) await edit.add({ team: "t1" }, { jobId: "t1-edit" }); // added only once
}, { concurrency: 3 });

const report = new Promise((resolve) => {
  const editor = edit.process(async () => {
    const parts = await db.hgetall(findings);
    resolve({ editor, text: Object.keys(parts).sort().map((part) => parts[part]).join(" + ") });
  });
});

const parts = ["history", "food", "travel"];
await db.set(left, parts.length);
for (const part of parts) await research.add({ part }, { jobId: `t1-${part}`, attempts: 3 });

const { editor, text } = await report;
console.log(text);
await Promise.all([researchers.stop(), editor.stop()]);
await db.close();
```

```text output
food of Hampi + history of Hampi + travel of Hampi
```

Queues and locks need a 1.0 server. More: [agent state](https://ssdiskdb.manojgowda.in/docs/ai/agents/state/), [task queues](https://ssdiskdb.manojgowda.in/docs/ai/agents/task-queues/) and [locks](https://ssdiskdb.manojgowda.in/docs/ai/agents/locks/).

## Methods used {#methods}

[`withLock`](/api/locks/#withLock), [`queue`](/api/queues/#queue), [`atomic`](/api/transactions/#atomic), [`hgetall`](/api/hashes/#hgetall)
