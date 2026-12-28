---
title: "AI Chat Memory in Node.js"
description: "Keep AI chat history, long-term facts and user preferences in Node.js with SSDiskDB: one reply function that builds its prompt from stored memory."
keywords: ["AI chat history Node.js","persistent AI memory","chatbot memory JavaScript","AI conversation storage"]
slug: /ai/memory/
sidebar_label: "Chat memory"
sidebar_position: 1
---

A model forgets everything after each call. Your application has to send the memory along, so it must store it first.

| What | Key | Type | Expiry |
| --- | --- | --- | --- |
| Conversation | `ai:chat:{chatId}:messages` | list | 90 days after the last message |
| Facts the assistant learned | `ai:user:{userId}:memory` | hash | none |
| Settings the user chose | `ai:user:{userId}:preferences` | hash | none |

```mermaid
sequenceDiagram
    participant A as Your application
    participant S as SSDiskDB
    participant L as LLM
    A->>S: settings, facts, last 10 messages
    S-->>A: memory
    A->>L: memory + question
    L-->>A: answer
    A->>S: save question and answer
```

`askModel` stands in for your model call.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

async function askModel(messages) {
  return messages[0].content.includes("Mysuru") ? "It is close to Chamundi Hill." : "Where are you?";
}

async function reply(userId, chatId, text) {
  const key = `ai:chat:${chatId}:messages`;
  const [settings, facts, history] = await Promise.all([
    db.hgetall(`ai:user:${userId}:preferences`),
    db.hgetall(`ai:user:${userId}:memory`),
    db.lrange(key, -10, -1) // the last ten messages
  ]);
  const system = `Answer in ${settings.language ?? "English"}. Known: ${Object.values(facts).join("; ") || "nothing"}.`;
  const question = { role: "user", content: text };
  const answer = await askModel([{ role: "system", content: system }, ...history, question]);
  await db.rpush(key, [question, { role: "assistant", content: answer }]);
  await db.expire(key, 90 * 24 * 3600 * 1000);
  return answer;
}

console.log(await reply("asha", "c1", "Where can I walk?"));
await db.hset("ai:user:asha:memory", "city", "lives in Mysuru"); // learned from the answer
console.log(await reply("asha", "c2", "Where can I walk?"));     // a new chat still knows it
console.log("messages in c1:", await db.llen("ai:chat:c1:messages"));

await db.hdel("ai:user:asha:memory", "city"); // "forget where I live"
console.log("facts:", Object.keys(await db.hgetall("ai:user:asha:memory")).length);
await db.close();
```

```text output
Where are you?
It is close to Chamundi Hill.
messages in c1: 2
facts: 0
```

## How it works {#how}

1. The three reads run together, so memory costs one round trip.
2. A fact has a name (`city`), so a newer fact replaces the old one.
3. Question and answer are saved in one `rpush`, after the answer. A failed call leaves no half conversation.

## Limits {#limits}

- A list is rewritten on every change. It is fine for hundreds of messages; for longer chats, use one key for each message.
- Stored text goes back into prompts. Treat it as data: users can write instructions in it.
- Check that the chat belongs to the signed-in user. The chat ID comes from the browser.

More: [short-term memory](https://ssdiskdb.manojgowda.in/docs/ai/memory/short-term/), [long-term memory with importance](https://ssdiskdb.manojgowda.in/docs/ai/memory/long-term/) and a [ChatGPT-like application](https://ssdiskdb.manojgowda.in/docs/ai/examples/chat-application/).

## Methods used {#methods}

[`rpush`](/api/lists/#rpush), [`lrange`](/api/lists/#lrange), [`hgetall`](/api/hashes/#hgetall), [`hset`](/api/hashes/#hset), [`expire`](/api/keys/#expire)
