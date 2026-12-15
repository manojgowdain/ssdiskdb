// Bun's built-in Redis client against SSDiskDB's Redis port (CI job "Bun and Deno clients").
import { RedisClient } from "bun";

const redis = new RedisClient(process.argv[2]);
await redis.set("greeting", "hello");
const greeting = await redis.get("greeting");
redis.close();
if (greeting !== "hello") throw new Error(`expected hello, got ${greeting}`);
console.log(greeting);
