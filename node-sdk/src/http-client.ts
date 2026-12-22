// The HTTP transport of the remote client: POST /api/rpc on the engine, with
// a handshake and a heartbeat. Taken from the 0.x RemoteSSDiskDBClient
// (legacy/node-0.x/core/index.ts) without its local-dashboard members.
import { fromWire, toWire } from "./wire-json.ts";
import { Queue, Topic, Lock, withLock as runWithLock, electLeader as startElection, type Caller, type LockOptions, type Lease, type Election } from "./helpers.ts";
import type {
  SSDiskDBClient, SetOptions, DelOptions, MSetEntry, BatchOperation, ScanOptions, ScanResult, ScanKeysOptions, ScanKeysResult,
  ZRangeOptions, ZRangeByScoreOptions, ScoreBound, AtomicRequest, AtomicResult, RateLimitOptions, RateLimitResult,
  StatsSnapshot, PubSubSubscription
} from "./types.ts";
export class HttpSSDiskDBClient implements SSDiskDBClient {
  public remoteUrl: string;
  public apiKey: string;
  public serverId: string;
  private heartbeatInterval?: ReturnType<typeof setInterval>;
  /** Deadline of one RPC call (requestTimeoutMs, as the gRPC client); undefined = wait as long as the server takes. */
  private readonly timeoutMs?: number;

  constructor(remoteUrl: string, apiKey: string, serverId: string, requestTimeoutMs?: number) {
    this.remoteUrl = remoteUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.serverId = serverId;
    this.timeoutMs = requestTimeoutMs;
  }

  /** An abort signal for one call, or none. The handshake and heartbeat get at least 5 s: they are not on a request path. */
  private deadline(min = 0): AbortSignal | undefined {
    if (this.timeoutMs === undefined) return undefined;
    return AbortSignal.timeout(Math.max(this.timeoutMs, min));
  }

  async handshake(): Promise<void> {
    try {
      const res = await fetch(`${this.remoteUrl}/api/handshake`, {
        method: "GET",
        redirect: "manual",
        signal: this.deadline(5000),
        headers: {
          "X-API-Key": this.apiKey,
          "X-Server-Id": this.serverId
        }
      });
      this.refuseRedirect(res);
      if (res.status === 403) {
        throw new Error(`Forbidden: Invalid API Key or Server ID ("${this.serverId}")`);
      }
      if (!res.ok) {
        throw new Error(`Handshake failed: Server returned ${res.status}`);
      }
      this.startHeartbeat();
    } catch (err: any) {
      if (err.message.includes("Forbidden") || err.message.includes("Handshake") || err.message.includes("redirected")) {
        throw err;
      }
      throw new Error(`Connection check failed: Central server is unreachable at ${this.remoteUrl} (${err.message})`);
    }
  }

  private startHeartbeat() {
    this.sendHeartbeat().catch(err => {
      console.error(`[SSDiskDB Client] Initial heartbeat failed: ${err.message}`);
    });
    this.heartbeatInterval = setInterval(() => {
      this.sendHeartbeat().catch(err => {
        console.error(`[SSDiskDB Client] Periodic heartbeat failed: ${err.message}`);
      });
    }, 10000);
  }

  /**
   * Redirects are never followed: fetch turns a redirected POST into a GET without its body, so a server behind a
   * proxy that sends http:// to https:// answered every call with "Not Found" while the GET handshake still passed.
   * Say what to change instead.
   */
  private refuseRedirect(res: Response): void {
    const redirected = res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
    if (!redirected) return;
    const to = res.headers.get("location");
    const https = this.remoteUrl.startsWith("http://") && (!to || to.startsWith("https://"));
    throw new Error(
      `The server redirected ${this.remoteUrl}${to ? ` to ${to}` : ""}. ` +
      (https
        ? `It is served over HTTPS: connect with ssdiskdb+https://<api-key>@<host>/<server-id> (or remoteUrl: "https://...").`
        : `Connect to the address it redirects to.`)
    );
  }

  private async sendHeartbeat(): Promise<void> {
    try {
      const res = await fetch(`${this.remoteUrl}/api/heartbeat`, {
        method: "POST",
        redirect: "manual",
        signal: this.deadline(5000),
        headers: {
          "X-API-Key": this.apiKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ serverId: this.serverId })
      });
      this.refuseRedirect(res);
      if (res.status === 403) {
        console.warn(`[SSDiskDB Client] WARNING: This client server ("${this.serverId}") is not authorized/registered on the central cache server.`);
      } else if (!res.ok) {
        const text = await res.text();
        console.warn(`[SSDiskDB Client] Heartbeat server error: ${text}`);
      }
    } catch (err: any) {
      console.warn(`[SSDiskDB Client] Heartbeat network error: ${err.message}`);
    }
  }

  private async rpc(action: string, args: any[]): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${this.remoteUrl}/api/rpc`, {
      method: "POST",
      redirect: "manual",
      signal: this.deadline(),
      headers: {
        "X-API-Key": this.apiKey,
        "X-Server-Id": this.serverId,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action, args: toWire(args), wire: 2 })
      });
    } catch (err: any) {
      if (err?.name === "TimeoutError") throw new Error(`SSDiskDB request "${action}" timed out after ${this.timeoutMs} ms`);
      throw err;
    }
    this.refuseRedirect(res);

    if (res.status === 403) {
      throw new Error(`Connection Forbidden: This client server ("${this.serverId}") is not authorized/registered on the central cache server.`);
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`RPC server error: ${text}`);
    }

    const json = await res.json();
    return fromWire(json.result);
  }

  async set(key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.rpc("set", [key, value, options]);
  }

  async get(key: string): Promise<any> {
    return this.rpc("get", [key]);
  }

  async del(key: string, options?: DelOptions): Promise<any> {
    return this.rpc("del", options === undefined ? [key] : [key, options]);
  }

  async exists(key: string): Promise<boolean> {
    return this.rpc("exists", [key]);
  }

  async expire(key: string, ttl: number): Promise<boolean> {
    return this.rpc("expire", [key, ttl]);
  }

  async ttl(key: string): Promise<number> {
    return this.rpc("ttl", [key]);
  }

  async persist(key: string): Promise<boolean> {
    return this.rpc("persist", [key]);
  }

  async mget(keys: string[]): Promise<any[]> {
    return this.rpc("mget", [keys]);
  }

  async mset(entries: MSetEntry[]): Promise<number> {
    return this.rpc("mset", [entries]);
  }

  async mdelete(keys: string[]): Promise<number> {
    return this.rpc("mdelete", [keys]);
  }

  async batch(operations: BatchOperation[]): Promise<number> {
    return this.rpc("batch", [operations]);
  }

  async scan(options: ScanOptions = {}): Promise<ScanResult> {
    return this.rpc("scan", [options]);
  }

  async *streamScan(options: ScanOptions = {}): AsyncIterable<{ key: string; value: any }> {
    let cursor = options.cursor ?? undefined;
    while (true) {
      const page = await this.scan({ ...options, cursor });
      for (const entry of page.entries) yield entry;
      if (!page.cursor) return;
      cursor = page.cursor;
    }
  }

  async stats(): Promise<StatsSnapshot> {
    return this.rpc("stats", []);
  }

  async incr(key: string, num: number = 1): Promise<number> {
    return this.rpc("incr", [key, num]);
  }

  async hset(name: string, key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.rpc("hset", [name, key, value, options]);
  }

  async hget(name: string, key: string): Promise<any> {
    return this.rpc("hget", [name, key]);
  }

  async hdel(name: string, key: string): Promise<any> {
    return this.rpc("hdel", [name, key]);
  }

  async zset(name: string, key: string, score: number, options: SetOptions = {}): Promise<any> {
    return this.rpc("zset", [name, key, score, options]);
  }

  async zget(name: string, key: string): Promise<any> {
    return this.rpc("zget", [name, key]);
  }

  async zdel(name: string, key: string): Promise<any> {
    return this.rpc("zdel", [name, key]);
  }

  async multi(): Promise<true> { throw new Error("MULTI is not supported by the remote HTTP transport"); }
  async exec(): Promise<any[]> { throw new Error("EXEC is not supported by the remote HTTP transport"); }
  async discard(): Promise<true> { throw new Error("DISCARD is not supported by the remote HTTP transport"); }
  async watch(_keys: string[]): Promise<true> { throw new Error("WATCH is not supported by the remote HTTP transport"); }
  async unwatch(): Promise<true> { throw new Error("UNWATCH is not supported by the remote HTTP transport"); }
  /** Publishes on a subject; returns how many subscribers received it. */
  async publish(subject: string, message: string): Promise<number> {
    return (await this.rest("publish", { subject, message })).receivers;
  }
  /** Sends a request and waits for one reply (request/reply). */
  async request(subject: string, message: string, options: { timeoutMs?: number } = {}): Promise<string> {
    return (await this.rest("request", { subject, message, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) })).message;
  }
  /** Receives messages on a subject (NATS rules: "*" one token, ">" the rest), over Server-Sent Events. */
  async subscribe(subject: string, listener: (message: string, subject: string, replyTo?: string) => void): Promise<PubSubSubscription> {
    return this.listen(subject, (m) => listener(m.message, m.subject, m.replyTo));
  }
  async unsubscribe(subject?: string): Promise<number> { return this.closeSubscriptions(subject); }
  /** Like subscribe(), with the listener called as (subject, message). */
  async psubscribe(pattern: string, listener: (channel: string, message: string) => void): Promise<PubSubSubscription> {
    return this.listen(pattern, (m) => listener(m.subject, m.message));
  }
  async punsubscribe(pattern?: string): Promise<number> { return this.closeSubscriptions(pattern); }

  private readonly subscriptions = new Map<string, Set<PubSubSubscription>>();
  private authHeaders(): Record<string, string> { return { "X-API-Key": this.apiKey, "X-Server-Id": this.serverId }; }
  private async rest(name: string, body: unknown): Promise<any> {
    const res = await fetch(`${this.remoteUrl}/v1/${name}`, {
      method: "POST", redirect: "manual", signal: this.deadline(),
      headers: { ...this.authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    this.refuseRedirect(res);
    const text = await res.text();
    if (!res.ok) throw new Error(`${name} failed: ${text}`);
    return JSON.parse(text);
  }
  private async listen(subject: string, deliver: (m: { subject: string; message: string; replyTo?: string }) => void): Promise<PubSubSubscription> {
    const controller = new AbortController();
    const res = await fetch(`${this.remoteUrl}/v1/subscribe?subject=${encodeURIComponent(subject)}`, {
      headers: { ...this.authHeaders(), Accept: "text/event-stream" }, signal: controller.signal, redirect: "manual"
    });
    this.refuseRedirect(res);
    if (!res.ok || !res.body) throw new Error(`subscribe failed: ${await res.text()}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    void (async () => {
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            if (!/^event: message$/m.test(block)) continue;
            const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
            const m = JSON.parse(data);
            const message = m.encoding === "base64" ? new TextDecoder().decode(Uint8Array.from(atob(m.message), (c) => c.charCodeAt(0))) : m.message;
            deliver({ subject: m.subject, message, replyTo: m.replyTo });
          }
        }
      } catch { /* unsubscribed or disconnected */ }
    })();
    const set = this.subscriptions.get(subject) ?? new Set();
    this.subscriptions.set(subject, set);
    const subscription: PubSubSubscription = { unsubscribe: () => { controller.abort(); set.delete(subscription); } };
    set.add(subscription);
    return subscription;
  }
  private closeSubscriptions(subject?: string): number {
    let closed = 0;
    for (const [name, set] of this.subscriptions) {
      if (subject !== undefined && name !== subject) continue;
      for (const subscription of [...set]) { subscription.unsubscribe(); closed++; }
    }
    return closed;
  }
  async pubsubChannels(_pattern = "*"): Promise<string[]> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async pubsubNumsub(_channel: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }

  async setnx(key: string, value: any, options: SetOptions = {}): Promise<number> {
    return this.rpc("setnx", [key, value, options]);
  }

  async getset(key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.rpc("getset", [key, value, options]);
  }

  async append(key: string, value: string): Promise<number> {
    return this.rpc("append", [key, value]);
  }

  async strlen(key: string): Promise<number> {
    return this.rpc("strlen", [key]);
  }

  async unlink(key: string, options?: DelOptions): Promise<number> {
    return this.rpc("unlink", options === undefined ? [key] : [key, options]);
  }

  async expireat(key: string, timestampMs: number): Promise<boolean> {
    return this.rpc("expireat", [key, timestampMs]);
  }

  async pexpire(key: string, ttl: number): Promise<boolean> {
    return this.rpc("pexpire", [key, ttl]);
  }

  async pttl(key: string): Promise<number> {
    return this.rpc("pttl", [key]);
  }

  async type(key: string): Promise<string> {
    return this.rpc("type", [key]);
  }

  async rename(key: string, newKey: string): Promise<void> {
    await this.rpc("rename", [key, newKey]);
  }

  async renamenx(key: string, newKey: string): Promise<boolean> {
    return this.rpc("renamenx", [key, newKey]);
  }

  async keys(pattern: string = "*"): Promise<string[]> {
    return this.rpc("keys", [pattern]);
  }

  async randomkey(): Promise<string | undefined> {
    return this.rpc("randomkey", []);
  }

  async scanKeys(options: ScanKeysOptions = {}): Promise<ScanKeysResult> {
    return this.rpc("scanKeys", [options]);
  }

  async dbsize(): Promise<number> {
    return this.rpc("dbsize", []);
  }

  async flushall(): Promise<void> {
    await this.rpc("flushall", []);
  }

  async msetnx(entries: MSetEntry[]): Promise<number> {
    return this.rpc("msetnx", [entries]);
  }

  async decr(key: string, num: number = 1): Promise<number> {
    return this.rpc("decr", [key, num]);
  }

  async incrby(key: string, num: number): Promise<number> {
    return this.rpc("incrby", [key, num]);
  }

  async decrby(key: string, num: number): Promise<number> {
    return this.rpc("decrby", [key, num]);
  }

  async hgetall(name: string): Promise<Record<string, any>> {
    return this.rpc("hgetall", [name]);
  }

  async hmget(name: string, fields: string[]): Promise<any[]> {
    return this.rpc("hmget", [name, fields]);
  }

  async hmset(name: string, values: Record<string, any>, options: SetOptions = {}): Promise<number> {
    return this.rpc("hmset", [name, values, options]);
  }

  async hexists(name: string, key: string): Promise<boolean> {
    return this.rpc("hexists", [name, key]);
  }

  async hlen(name: string): Promise<number> {
    return this.rpc("hlen", [name]);
  }

  async hkeys(name: string): Promise<string[]> {
    return this.rpc("hkeys", [name]);
  }

  async hvals(name: string): Promise<any[]> {
    return this.rpc("hvals", [name]);
  }

  async hincrby(name: string, key: string, amount: number): Promise<number> {
    return this.rpc("hincrby", [name, key, amount]);
  }

  async zrem(name: string, key: string): Promise<number> {
    return this.rpc("zrem", [name, key]);
  }

  async zrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<any> {
    return this.rpc("zrange", options === undefined ? [name, start, stop] : [name, start, stop, options]);
  }

  async zrevrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<any> {
    return this.rpc("zrevrange", options === undefined ? [name, start, stop] : [name, start, stop, options]);
  }

  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options?: ZRangeByScoreOptions): Promise<any> {
    return this.rpc("zrangebyscore", options === undefined ? [name, min, max] : [name, min, max, options]);
  }

  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options?: ZRangeByScoreOptions): Promise<any> {
    return this.rpc("zrevrangebyscore", options === undefined ? [name, max, min] : [name, max, min, options]);
  }

  async zrevrank(name: string, key: string): Promise<number | undefined> {
    return this.rpc("zrevrank", [name, key]);
  }

  async zcount(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    return this.rpc("zcount", [name, min, max]);
  }

  async zincrby(name: string, key: string, increment: number): Promise<number> {
    return this.rpc("zincrby", [name, key, increment]);
  }

  async zremrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    return this.rpc("zremrangebyscore", [name, min, max]);
  }

  async atomic(request: AtomicRequest): Promise<AtomicResult> {
    return this.rpc("atomic", [request]);
  }

  async cas(key: string, expected: any, value: any, options?: { ttl?: number }): Promise<boolean> {
    return this.rpc("cas", options === undefined ? [key, expected, value] : [key, expected, value, options]);
  }

  async rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    return this.rpc("rateLimit", [key, options]);
  }

  async zrank(name: string, key: string): Promise<number | undefined> {
    return this.rpc("zrank", [name, key]);
  }

  async zscore(name: string, key: string): Promise<number | undefined> {
    return this.rpc("zscore", [name, key]);
  }

  async zcard(name: string): Promise<number> {
    return this.rpc("zcard", [name]);
  }

  async setbit(key: string, offset: number, value: 0 | 1): Promise<number> { return this.rpc("setbit", [key, offset, value]); }
  async getbit(key: string, offset: number): Promise<number> { return this.rpc("getbit", [key, offset]); }
  async bitcount(key: string): Promise<number> { return this.rpc("bitcount", [key]); }
  async bitop(operation: "AND" | "OR" | "XOR", destination: string, keys: string[]): Promise<number> { return this.rpc("bitop", [operation, destination, keys]); }
  async bitfield(key: string, operations: Array<{ operation: "GET" | "SET" | "INCRBY"; offset: number; value?: number }>): Promise<Array<number | null>> { return this.rpc("bitfield", [key, operations]); }
  async pfadd(key: string, values: any[]): Promise<number> { return this.rpc("pfadd", [key, values]); }
  async pfcount(keys: string[]): Promise<number> { return this.rpc("pfcount", [keys]); }
  async pfmerge(destination: string, sources: string[]): Promise<number> { return this.rpc("pfmerge", [destination, sources]); }
  async geoadd(key: string, entries: Array<{ longitude: number; latitude: number; member: string }>): Promise<number> { return this.rpc("geoadd", [key, entries]); }
  async geodist(key: string, first: string, second: string, unit?: "m" | "km" | "mi"): Promise<number | undefined> { return this.rpc("geodist", [key, first, second, unit]); }
  async geosearch(key: string, longitude: number, latitude: number, radius: number, unit?: "m" | "km" | "mi"): Promise<string[]> { return this.rpc("geosearch", [key, longitude, latitude, radius, unit]); }
  async xadd(key: string, fields: Record<string, any>, id?: string): Promise<string> { return this.rpc("xadd", [key, fields, id]); }
  async xrange(key: string, start?: string, end?: string, count?: number): Promise<Array<{ id: string; fields: Record<string, any> }>> { return this.rpc("xrange", [key, start, end, count]); }
  async xread(streams: Record<string, string>, count?: number): Promise<Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }>> { return this.rpc("xread", [streams, count]); }
  async jsonset(key: string, value: any, path?: string): Promise<true> { return this.rpc("jsonset", [key, value, path]); }
  async jsonget(key: string, path?: string): Promise<any> { return this.rpc("jsonget", [key, path]); }
  async jsondel(key: string, path?: string): Promise<number> { return this.rpc("jsondel", [key, path]); }

  async lpush(name: string, values: any[]): Promise<number> {
    return this.rpc("lpush", [name, values]);
  }

  async rpush(name: string, values: any[]): Promise<number> {
    return this.rpc("rpush", [name, values]);
  }

  async lpop(name: string): Promise<any> {
    return this.rpc("lpop", [name]);
  }

  async rpop(name: string): Promise<any> {
    return this.rpc("rpop", [name]);
  }

  async lrange(name: string, start: number, stop: number): Promise<any[]> {
    return this.rpc("lrange", [name, start, stop]);
  }

  async llen(name: string): Promise<number> {
    return this.rpc("llen", [name]);
  }

  async lindex(name: string, index: number): Promise<any> {
    return this.rpc("lindex", [name, index]);
  }

  async sadd(name: string, values: any[]): Promise<number> {
    return this.rpc("sadd", [name, values]);
  }

  async srem(name: string, values: any[]): Promise<number> {
    return this.rpc("srem", [name, values]);
  }

  async smembers(name: string): Promise<any[]> {
    return this.rpc("smembers", [name]);
  }

  async sismember(name: string, value: any): Promise<boolean> {
    return this.rpc("sismember", [name, value]);
  }

  async scard(name: string): Promise<number> {
    return this.rpc("scard", [name]);
  }

  // --- 1.0 helpers (step 12.9): any operation, queues, topics, locks, leader election.
  /** Runs any engine operation by name, e.g. call("queueCounts", "emails"). */
  async call(operation: string, ...args: unknown[]): Promise<any> { return this.rpc(operation, args); }
  private get caller(): Caller { return (operation, args) => this.rpc(operation, args); }
  /** A job queue. */
  queue<T = any>(name: string): Queue<T> { return new Queue<T>(this.caller, name); }
  /** An event topic (a stream with consumer groups). */
  topic<F = Record<string, any>>(name: string): Topic<F> { return new Topic<F>(this.caller, name); }
  /** A distributed lock with fencing tokens. */
  lock(name: string, options?: LockOptions): Lock { return new Lock(this.caller, name, options); }
  /** Runs fn while holding lock `name`, renewing it in the background. */
  withLock<R>(name: string, fn: (lease: Lease) => R | Promise<R>, options?: LockOptions & { wait?: number }): Promise<R> {
    return runWithLock(this.caller, name, fn, options);
  }
  /** Campaigns for leader of `group` until stopped. */
  electLeader(group: string, options?: { candidate?: string; ttl?: number; onChange?: (isLeader: boolean) => void }): Election {
    return startElection(this.caller, group, options);
  }

  async close(): Promise<void> {
    this.closeSubscriptions();
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
  }
}
