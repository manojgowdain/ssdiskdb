---
title: "Vercel AI SDK, LangChain.js, LangGraph.js and MCP"
description: "Use SSDiskDB with JavaScript AI frameworks: chat persistence for the Vercel AI SDK, a LangChain.js cache, a LangGraph.js checkpointer and MCP tools."
keywords: ["LangChain.js cache","LangGraph.js checkpointer","Vercel AI SDK persistence","MCP server JavaScript"]
slug: /ai/frameworks/
sidebar_label: "AI frameworks"
sidebar_position: 6
---

There is **no official SSDiskDB package** for any of these frameworks. The code below consists of example adapters: short, tested, and yours to copy.

| Framework | What you get | Tested with |
| --- | --- | --- |
| [Vercel AI SDK](#ai-sdk) | saved chats | `ai` 6 |
| [LangChain.js](#langchain) | response cache | `@langchain/core` 1.5 |
| [LangGraph.js](#langgraph) | checkpoints | `@langchain/langgraph` 1.8 |
| [MCP](#mcp) | tools that remember | `@modelcontextprotocol/sdk` 1.32 |
| [Ollama](#ollama) | memory for local models | its HTTP API format |

The mock models only make the programs run without an account. Use your own model in their place.

## Vercel AI SDK {#ai-sdk}

Save the messages in `onFinish`, and load them when the chat is opened again.

```js framework
import { connect } from "@manojgowdain/ssdiskdb";
import { convertToModelMessages, streamText } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";

const db = await connect(process.env.SSDISKDB_URL);
const loadChat = async (id) => (await db.get(`ai:chat:${id}:ui`)) ?? [];

// The body of app/api/chat/route.ts
async function POST(request, model) {
  const { id, messages } = await request.json();
  const result = streamText({ model, messages: await convertToModelMessages(messages) });
  return result.toUIMessageStreamResponse({
    originalMessages: messages,
    onFinish: ({ messages }) => db.set(`ai:chat:${id}:ui`, messages, { ttl: 90 * 24 * 3600 * 1000 })
  });
}

const model = new MockLanguageModelV3({
  doStream: async () => ({ stream: simulateReadableStream({ chunks: [
    { type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: "Hi Asha!" }, { type: "text-end", id: "1" },
    { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 3 }, outputTokens: { total: 1 } } }
  ] }) })
});
const messages = [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }];
const response = await POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify({ id: "c1", messages }) }), model);
await response.text(); // the browser reads the stream

for (const { role, parts } of await loadChat("c1")) {
  console.log(`${role}: ${parts.findLast((part) => part.type === "text").text}`);
}
await db.close();
```

```text output
user: Hello
assistant: Hi Asha!
```

In Next.js, use the Node.js runtime and one shared connection, as in the [Next.js guide](/frameworks/nextjs/). A middleware that caches answers is on the [website](https://ssdiskdb.manojgowda.in/docs/ai/integrations/vercel-ai-sdk/).

## LangChain.js {#langchain}

```js framework
import { createHash } from "node:crypto";
import { connect } from "@manojgowdain/ssdiskdb";
import { BaseCache, deserializeStoredGeneration, serializeGeneration } from "@langchain/core/caches";
import { FakeListChatModel } from "@langchain/core/utils/testing";

class SSDiskDBCache extends BaseCache {
  constructor(db, { ttl } = {}) {
    super();
    this.db = db;
    this.ttl = ttl;
  }
  key(prompt, llmKey) { // llmKey holds the model and its settings
    return `ai:cache:langchain:${createHash("sha256").update(`${llmKey}|${prompt}`).digest("hex")}`;
  }
  async lookup(prompt, llmKey) {
    const stored = await this.db.get(this.key(prompt, llmKey));
    return stored === undefined ? null : stored.map(deserializeStoredGeneration);
  }
  async update(prompt, llmKey, generations) {
    await this.db.set(this.key(prompt, llmKey), generations.map(serializeGeneration), { ttl: this.ttl });
  }
}

const db = await connect(process.env.SSDISKDB_URL);
const cache = new SSDiskDBCache(db, { ttl: 24 * 3600 * 1000 });
const model = new FakeListChatModel({ responses: ["first answer", "second answer"], cache });
console.log((await model.invoke("What is a B-tree?")).content);
console.log((await model.invoke("What is a B-tree?")).content); // from the cache
console.log((await model.invoke("What is a heap?")).content);
await db.close();
```

```text output
first answer
first answer
second answer
```

## LangGraph.js {#langgraph}

A checkpointer lets a graph stop, for a person or a crash, and continue in another process.

```js framework
import { connect } from "@manojgowdain/ssdiskdb";
import { BaseCheckpointSaver, WRITES_IDX_MAP, copyCheckpoint, getCheckpointId } from "@langchain/langgraph-checkpoint";
import { Annotation, Command, END, START, StateGraph, interrupt } from "@langchain/langgraph";

class SSDiskDBSaver extends BaseCheckpointSaver {
  constructor(db) {
    super();
    this.db = db;
  }
  key({ thread_id, checkpoint_ns = "" }) {
    return `ai:langgraph:${encodeURIComponent(thread_id)}:${encodeURIComponent(checkpoint_ns)}`;
  }
  async dump(value) {
    const [type, bytes] = await this.serde.dumpsTyped(value);
    return [type, Buffer.from(bytes).toString("base64")];
  }
  load([type, text]) {
    return this.serde.loadsTyped(type, new Uint8Array(Buffer.from(text, "base64")));
  }
  async tuple({ thread_id, checkpoint_ns = "" }, id, row) {
    const config = (checkpoint_id) => ({ configurable: { thread_id, checkpoint_ns, checkpoint_id } });
    const writes = Object.values(await this.db.hgetall(`${this.key({ thread_id, checkpoint_ns })}:${id}`));
    writes.sort((a, b) => (a.task === b.task ? a.index - b.index : a.task < b.task ? -1 : 1));
    return {
      config: config(id),
      checkpoint: await this.load(row.checkpoint),
      metadata: await this.load(row.metadata),
      pendingWrites: await Promise.all(writes.map(async (write) => [write.task, write.channel, await this.load(write.value)])),
      ...(row.parent ? { parentConfig: config(row.parent) } : {})
    };
  }
  async getTuple(config) {
    const key = this.key(config.configurable);
    // Checkpoint IDs grow with time, so the largest is the newest
    const id = getCheckpointId(config) || (await this.db.hkeys(key)).sort().at(-1);
    const row = id ? await this.db.hget(key, id) : undefined;
    return row && this.tuple(config.configurable, id, row);
  }
  async *list(config, { limit = Infinity, before, filter = {} } = {}) {
    const rows = await this.db.hgetall(this.key(config.configurable));
    const olderThan = before && getCheckpointId(before);
    for (const id of Object.keys(rows).sort().reverse()) {
      if (olderThan && id >= olderThan) continue;
      const found = await this.tuple(config.configurable, id, rows[id]);
      if (Object.entries(filter).some(([name, value]) => found.metadata?.[name] !== value)) continue;
      if (limit-- <= 0) return;
      yield found;
    }
  }
  async put(config, checkpoint, metadata) {
    const { thread_id, checkpoint_ns = "", checkpoint_id: parent = null } = config.configurable;
    await this.db.hset(this.key(config.configurable), checkpoint.id, {
      checkpoint: await this.dump(copyCheckpoint(checkpoint)), metadata: await this.dump(metadata), parent
    });
    return { configurable: { thread_id, checkpoint_ns, checkpoint_id: checkpoint.id } };
  }
  async putWrites(config, writes, task) {
    const key = `${this.key(config.configurable)}:${config.configurable.checkpoint_id}`;
    for (const [position, [channel, value]] of writes.entries()) {
      const index = WRITES_IDX_MAP[channel] ?? position;
      if (index >= 0 && (await this.db.hexists(key, `${task}:${index}`))) continue; // saved before
      await this.db.hset(key, `${task}:${index}`, { task, index, channel, value: await this.dump(value) });
    }
  }
  async deleteThread(threadId) {
    const pattern = `ai:langgraph:${encodeURIComponent(threadId)}:*`;
    for (const key of await this.db.keys(pattern)) await this.db.del(key);
  }
}

const State = Annotation.Root({ topic: Annotation(), text: Annotation() });
const build = (db) => new StateGraph(State)
  .addNode("write", ({ topic }) => ({ text: `Draft about ${topic}` }))
  .addNode("review", ({ text }) => ({ text: `${text} (${interrupt("Publish this?") === "yes" ? "approved" : "rejected"})` }))
  .addEdge(START, "write").addEdge("write", "review").addEdge("review", END)
  .compile({ checkpointer: new SSDiskDBSaver(db) });
const thread = { configurable: { thread_id: "t1" } };

const first = await connect(process.env.SSDISKDB_URL);
await build(first).invoke({ topic: "SSDs" }, thread);
console.log("waiting for:", (await build(first).getState(thread)).next[0]);
await first.close();

const later = await connect(process.env.SSDISKDB_URL); // for example after a restart
const app = build(later);
console.log((await app.invoke(new Command({ resume: "yes" }), thread)).text);
await app.checkpointer.deleteThread("t1");
console.log("after delete:", (await app.getState(thread)).values);
await later.close();
```

```text output
waiting for: review
Draft about SSDs (approved)
after delete: {}
```

`deleteThread` uses `keys`, which reads all key names. In a large database, use [`scanKeys`](/api/keys/#scanKeys) instead. `@langchain/langgraph-checkpoint-redis` does not work with SSDiskDB, because it needs RediSearch.

## MCP {#mcp}

The tools of an MCP server forget everything when the client stops it. Keep their state in SSDiskDB:

```js framework
import { connect } from "@manojgowdain/ssdiskdb";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const db = await connect(process.env.SSDISKDB_URL);

function createServer(userId) {
  const notes = `ai:mcp:notes:${userId}:notes`;
  const server = new McpServer({ name: "notes", version: "1.0.0" });
  const text = (text) => ({ content: [{ type: "text", text }] });
  server.registerTool("save_note", { description: "Save a note under a name", inputSchema: { name: z.string().max(100), note: z.string().max(10_000) } },
    async ({ name, note }) => { await db.hset(notes, name, note); return text(`Saved ${name}.`); });
  server.registerTool("read_note", { description: "Read a note by its name", inputSchema: { name: z.string() } },
    async ({ name }) => text((await db.hget(notes, name)) ?? "There is no such note."));
  return server;
}

async function session(tool, args) { // each call is a new client and a new server
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer("asha").connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  const result = await client.callTool({ name: tool, arguments: args });
  await client.close();
  return result.content[0].text;
}

console.log(await session("save_note", { name: "build", note: "Run npm test first." }));
console.log(await session("read_note", { name: "build" }));
await db.close();
```

```text output
Saved build.
Run npm test first.
```

For a real client, connect the server to a `StdioServerTransport`. Take the user from the sign-in, never from a tool argument, and do not offer a tool that runs any database operation.

## Ollama {#ollama}

Ollama needs no adapter. Send it the stored messages, and save the answer:

```js
const key = "ai:chat:home:messages";
const question = { role: "user", content: "What is my name?" };
const response = await fetch("http://localhost:11434/api/chat", {
  method: "POST",
  body: JSON.stringify({ model: "llama3.2", stream: false, messages: [...(await db.lrange(key, -20, -1)), question] })
});
const { message } = await response.json();
await db.rpush(key, [question, { role: "assistant", content: message.content }]);
```

Python frameworks, such as LangChain, LangGraph, CrewAI, LlamaIndex and AutoGen, are on the [website](https://ssdiskdb.manojgowda.in/docs/ai/integrations/).
