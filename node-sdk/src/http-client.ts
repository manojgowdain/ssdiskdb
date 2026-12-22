// The HTTP transport of the remote client: POST /api/rpc on the engine, with
// a handshake and a heartbeat. Taken from the 0.x RemoteSSDiskDBClient
// (legacy/node-0.x/core/index.ts) without its local-dashboard members.
import { fromWire, toWire } from "./wire-json.ts";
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

  private async request(action: string, args: any[]): Promise<any> {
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
    return this.request("set", [key, value, options]);
  }

  async get(key: string): Promise<any> {
    return this.request("get", [key]);
  }

  async del(key: string, options?: DelOptions): Promise<any> {
    return this.request("del", options === undefined ? [key] : [key, options]);
  }

  async exists(key: string): Promise<boolean> {
    return this.request("exists", [key]);
  }

  async expire(key: string, ttl: number): Promise<boolean> {
    return this.request("expire", [key, ttl]);
  }

  async ttl(key: string): Promise<number> {
    return this.request("ttl", [key]);
  }

  async persist(key: string): Promise<boolean> {
    return this.request("persist", [key]);
  }

  async mget(keys: string[]): Promise<any[]> {
    return this.request("mget", [keys]);
  }

  async mset(entries: MSetEntry[]): Promise<number> {
    return this.request("mset", [entries]);
  }

  async mdelete(keys: string[]): Promise<number> {
    return this.request("mdelete", [keys]);
  }

  async batch(operations: BatchOperation[]): Promise<number> {
    return this.request("batch", [operations]);
  }

  async scan(options: ScanOptions = {}): Promise<ScanResult> {
    return this.request("scan", [options]);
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
    return this.request("stats", []);
  }

  async incr(key: string, num: number = 1): Promise<number> {
    return this.request("incr", [key, num]);
  }

  async hset(name: string, key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.request("hset", [name, key, value, options]);
  }

  async hget(name: string, key: string): Promise<any> {
    return this.request("hget", [name, key]);
  }

  async hdel(name: string, key: string): Promise<any> {
    return this.request("hdel", [name, key]);
  }

  async zset(name: string, key: string, score: number, options: SetOptions = {}): Promise<any> {
    return this.request("zset", [name, key, score, options]);
  }

  async zget(name: string, key: string): Promise<any> {
    return this.request("zget", [name, key]);
  }

  async zdel(name: string, key: string): Promise<any> {
    return this.request("zdel", [name, key]);
  }

  async multi(): Promise<true> { throw new Error("MULTI is not supported by the remote HTTP transport"); }
  async exec(): Promise<any[]> { throw new Error("EXEC is not supported by the remote HTTP transport"); }
  async discard(): Promise<true> { throw new Error("DISCARD is not supported by the remote HTTP transport"); }
  async watch(_keys: string[]): Promise<true> { throw new Error("WATCH is not supported by the remote HTTP transport"); }
  async unwatch(): Promise<true> { throw new Error("UNWATCH is not supported by the remote HTTP transport"); }
  async publish(_channel: string, _message: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async subscribe(_channel: string, _listener: (message: string) => void): Promise<PubSubSubscription> {
    throw new Error("Pub/Sub subscriptions are not supported by the remote HTTP transport");
  }
  async unsubscribe(_channel?: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async psubscribe(_pattern: string, _listener: (channel: string, message: string) => void): Promise<PubSubSubscription> {
    throw new Error("Pub/Sub subscriptions are not supported by the remote HTTP transport");
  }
  async punsubscribe(_pattern?: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async pubsubChannels(_pattern = "*"): Promise<string[]> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }
  async pubsubNumsub(_channel: string): Promise<number> { throw new Error("Pub/Sub is not supported by the remote HTTP transport"); }

  async setnx(key: string, value: any, options: SetOptions = {}): Promise<number> {
    return this.request("setnx", [key, value, options]);
  }

  async getset(key: string, value: any, options: SetOptions = {}): Promise<any> {
    return this.request("getset", [key, value, options]);
  }

  async append(key: string, value: string): Promise<number> {
    return this.request("append", [key, value]);
  }

  async strlen(key: string): Promise<number> {
    return this.request("strlen", [key]);
  }

  async unlink(key: string, options?: DelOptions): Promise<number> {
    return this.request("unlink", options === undefined ? [key] : [key, options]);
  }

  async expireat(key: string, timestampMs: number): Promise<boolean> {
    return this.request("expireat", [key, timestampMs]);
  }

  async pexpire(key: string, ttl: number): Promise<boolean> {
    return this.request("pexpire", [key, ttl]);
  }

  async pttl(key: string): Promise<number> {
    return this.request("pttl", [key]);
  }

  async type(key: string): Promise<string> {
    return this.request("type", [key]);
  }

  async rename(key: string, newKey: string): Promise<void> {
    await this.request("rename", [key, newKey]);
  }

  async renamenx(key: string, newKey: string): Promise<boolean> {
    return this.request("renamenx", [key, newKey]);
  }

  async keys(pattern: string = "*"): Promise<string[]> {
    return this.request("keys", [pattern]);
  }

  async randomkey(): Promise<string | undefined> {
    return this.request("randomkey", []);
  }

  async scanKeys(options: ScanKeysOptions = {}): Promise<ScanKeysResult> {
    return this.request("scanKeys", [options]);
  }

  async dbsize(): Promise<number> {
    return this.request("dbsize", []);
  }

  async flushall(): Promise<void> {
    await this.request("flushall", []);
  }

  async msetnx(entries: MSetEntry[]): Promise<number> {
    return this.request("msetnx", [entries]);
  }

  async decr(key: string, num: number = 1): Promise<number> {
    return this.request("decr", [key, num]);
  }

  async incrby(key: string, num: number): Promise<number> {
    return this.request("incrby", [key, num]);
  }

  async decrby(key: string, num: number): Promise<number> {
    return this.request("decrby", [key, num]);
  }

  async hgetall(name: string): Promise<Record<string, any>> {
    return this.request("hgetall", [name]);
  }

  async hmget(name: string, fields: string[]): Promise<any[]> {
    return this.request("hmget", [name, fields]);
  }

  async hmset(name: string, values: Record<string, any>, options: SetOptions = {}): Promise<number> {
    return this.request("hmset", [name, values, options]);
  }

  async hexists(name: string, key: string): Promise<boolean> {
    return this.request("hexists", [name, key]);
  }

  async hlen(name: string): Promise<number> {
    return this.request("hlen", [name]);
  }

  async hkeys(name: string): Promise<string[]> {
    return this.request("hkeys", [name]);
  }

  async hvals(name: string): Promise<any[]> {
    return this.request("hvals", [name]);
  }

  async hincrby(name: string, key: string, amount: number): Promise<number> {
    return this.request("hincrby", [name, key, amount]);
  }

  async zrem(name: string, key: string): Promise<number> {
    return this.request("zrem", [name, key]);
  }

  async zrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<any> {
    return this.request("zrange", options === undefined ? [name, start, stop] : [name, start, stop, options]);
  }

  async zrevrange(name: string, start: number, stop: number, options?: ZRangeOptions): Promise<any> {
    return this.request("zrevrange", options === undefined ? [name, start, stop] : [name, start, stop, options]);
  }

  async zrangebyscore(name: string, min: ScoreBound, max: ScoreBound, options?: ZRangeByScoreOptions): Promise<any> {
    return this.request("zrangebyscore", options === undefined ? [name, min, max] : [name, min, max, options]);
  }

  async zrevrangebyscore(name: string, max: ScoreBound, min: ScoreBound, options?: ZRangeByScoreOptions): Promise<any> {
    return this.request("zrevrangebyscore", options === undefined ? [name, max, min] : [name, max, min, options]);
  }

  async zrevrank(name: string, key: string): Promise<number | undefined> {
    return this.request("zrevrank", [name, key]);
  }

  async zcount(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    return this.request("zcount", [name, min, max]);
  }

  async zincrby(name: string, key: string, increment: number): Promise<number> {
    return this.request("zincrby", [name, key, increment]);
  }

  async zremrangebyscore(name: string, min: ScoreBound, max: ScoreBound): Promise<number> {
    return this.request("zremrangebyscore", [name, min, max]);
  }

  async atomic(request: AtomicRequest): Promise<AtomicResult> {
    return this.request("atomic", [request]);
  }

  async cas(key: string, expected: any, value: any, options?: { ttl?: number }): Promise<boolean> {
    return this.request("cas", options === undefined ? [key, expected, value] : [key, expected, value, options]);
  }

  async rateLimit(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    return this.request("rateLimit", [key, options]);
  }

  async zrank(name: string, key: string): Promise<number | undefined> {
    return this.request("zrank", [name, key]);
  }

  async zscore(name: string, key: string): Promise<number | undefined> {
    return this.request("zscore", [name, key]);
  }

  async zcard(name: string): Promise<number> {
    return this.request("zcard", [name]);
  }

  async setbit(key: string, offset: number, value: 0 | 1): Promise<number> { return this.request("setbit", [key, offset, value]); }
  async getbit(key: string, offset: number): Promise<number> { return this.request("getbit", [key, offset]); }
  async bitcount(key: string): Promise<number> { return this.request("bitcount", [key]); }
  async bitop(operation: "AND" | "OR" | "XOR", destination: string, keys: string[]): Promise<number> { return this.request("bitop", [operation, destination, keys]); }
  async bitfield(key: string, operations: Array<{ operation: "GET" | "SET" | "INCRBY"; offset: number; value?: number }>): Promise<Array<number | null>> { return this.request("bitfield", [key, operations]); }
  async pfadd(key: string, values: any[]): Promise<number> { return this.request("pfadd", [key, values]); }
  async pfcount(keys: string[]): Promise<number> { return this.request("pfcount", [keys]); }
  async pfmerge(destination: string, sources: string[]): Promise<number> { return this.request("pfmerge", [destination, sources]); }
  async geoadd(key: string, entries: Array<{ longitude: number; latitude: number; member: string }>): Promise<number> { return this.request("geoadd", [key, entries]); }
  async geodist(key: string, first: string, second: string, unit?: "m" | "km" | "mi"): Promise<number | undefined> { return this.request("geodist", [key, first, second, unit]); }
  async geosearch(key: string, longitude: number, latitude: number, radius: number, unit?: "m" | "km" | "mi"): Promise<string[]> { return this.request("geosearch", [key, longitude, latitude, radius, unit]); }
  async xadd(key: string, fields: Record<string, any>, id?: string): Promise<string> { return this.request("xadd", [key, fields, id]); }
  async xrange(key: string, start?: string, end?: string, count?: number): Promise<Array<{ id: string; fields: Record<string, any> }>> { return this.request("xrange", [key, start, end, count]); }
  async xread(streams: Record<string, string>, count?: number): Promise<Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }>> { return this.request("xread", [streams, count]); }
  async jsonset(key: string, value: any, path?: string): Promise<true> { return this.request("jsonset", [key, value, path]); }
  async jsonget(key: string, path?: string): Promise<any> { return this.request("jsonget", [key, path]); }
  async jsondel(key: string, path?: string): Promise<number> { return this.request("jsondel", [key, path]); }

  async lpush(name: string, values: any[]): Promise<number> {
    return this.request("lpush", [name, values]);
  }

  async rpush(name: string, values: any[]): Promise<number> {
    return this.request("rpush", [name, values]);
  }

  async lpop(name: string): Promise<any> {
    return this.request("lpop", [name]);
  }

  async rpop(name: string): Promise<any> {
    return this.request("rpop", [name]);
  }

  async lrange(name: string, start: number, stop: number): Promise<any[]> {
    return this.request("lrange", [name, start, stop]);
  }

  async llen(name: string): Promise<number> {
    return this.request("llen", [name]);
  }

  async lindex(name: string, index: number): Promise<any> {
    return this.request("lindex", [name, index]);
  }

  async sadd(name: string, values: any[]): Promise<number> {
    return this.request("sadd", [name, values]);
  }

  async srem(name: string, values: any[]): Promise<number> {
    return this.request("srem", [name, values]);
  }

  async smembers(name: string): Promise<any[]> {
    return this.request("smembers", [name]);
  }

  async sismember(name: string, value: any): Promise<boolean> {
    return this.request("sismember", [name, value]);
  }

  async scard(name: string): Promise<number> {
    return this.request("scard", [name]);
  }


  async close(): Promise<void> {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
  }
}
