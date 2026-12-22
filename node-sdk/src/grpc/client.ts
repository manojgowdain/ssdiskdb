import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import type { SSDiskDBClient, SetOptions, MSetEntry, BatchOperation, ScanOptions, ScanResult, StatsSnapshot, PubSubSubscription } from "../types.ts";
import { SSDISKDB_PROTO_JSON } from "./proto-schema.generated.ts";
import { decodeValue, encodeValue } from "./value.ts";
import { fromWire, toWire } from "../wire-json.ts";
import { Queue, Topic, Lock, withLock as runWithLock, electLeader as startElection, type Caller, type LockOptions, type Lease, type Election } from "../helpers.ts";

export interface GrpcTlsClientOptions {
  rootCert?: Buffer | string;
  privateKey?: Buffer | string;
  certChain?: Buffer | string;
  serverName?: string;
}

export interface GrpcClientOptions {
  target: string;
  apiKey: string;
  serverId: string;
  tls?: GrpcTlsClientOptions;
  requestTimeoutMs?: number;
  maxMessageBytes?: number;
  keepaliveTimeMs?: number;
}


function bytes(value?: Buffer | string): Buffer | null {
  return value === undefined ? null : Buffer.isBuffer(value) ? value : Buffer.from(value);
}

export class GrpcSSDiskDBClient implements SSDiskDBClient {
  private readonly client: any;
  private readonly metadata: grpc.Metadata;
  private readonly timeoutMs: number;
  private closed = false;

  constructor(private readonly options: GrpcClientOptions) {
    const definition = protoLoader.fromJSON(SSDISKDB_PROTO_JSON, {
      keepCase: false,
      longs: Number,
      enums: String,
      defaults: true,
      oneofs: true,
      bytes: Buffer
    });
    const packageDefinition = grpc.loadPackageDefinition(definition) as any;
    const Service = packageDefinition.ssdiskdb.v1.SSDiskDB;
    const tls = options.tls;
    const credentials = tls
      ? grpc.credentials.createSsl(bytes(tls.rootCert), bytes(tls.privateKey), bytes(tls.certChain))
      : grpc.credentials.createInsecure();
    const maxMessageBytes = options.maxMessageBytes ?? 16 * 1024 * 1024;
    this.client = new Service(options.target, credentials, {
      "grpc.max_receive_message_length": maxMessageBytes,
      "grpc.max_send_message_length": maxMessageBytes,
      "grpc.keepalive_time_ms": options.keepaliveTimeMs ?? 60_000,
      "grpc.keepalive_timeout_ms": 20_000,
      ...(tls?.serverName ? { "grpc.ssl_target_name_override": tls.serverName, "grpc.default_authority": tls.serverName } : {})
    });
    this.metadata = new grpc.Metadata();
    this.metadata.set("authorization", `Bearer ${options.apiKey}`);
    this.metadata.set("x-ssdiskdb-server-id", options.serverId);
    this.timeoutMs = options.requestTimeoutMs ?? 5000;
  }

  /** The long-lived gRPC stub reused for every RPC on this client. */
  get grpcStub(): unknown {
    return this.client;
  }

  async handshake(): Promise<void> {
    const response = await this.rpc("handshake", { serverId: this.options.serverId });
    if (!response.accepted) throw new Error("gRPC server rejected the client handshake");
  }

  private rpc(method: string, request: any, timeoutMs = this.timeoutMs): Promise<any> {
    if (this.closed) return Promise.reject(new Error("gRPC client is closed"));
    return new Promise((resolve, reject) => {
      this.client[method](request, this.metadata, { deadline: Date.now() + timeoutMs }, (error: grpc.ServiceError | null, response: any) => {
        if (error) {
          const safe = new Error(error.details || error.message);
          (safe as any).code = error.code;
          reject(safe);
        } else resolve(response);
      });
    });
  }

  private encodeClientValue(value: any): any {
    return encodeValue(value);
  }

  private decodeClientValue(value: any): any {
    return decodeValue(value);
  }

  async set(key: string, value: any, options: SetOptions = {}): Promise<number> {
    // The typed Set message carries a TTL only; conditional writes go through Invoke.
    if (options.nx || options.xx || options.keepTtl || options.get) return this.invoke("set", [key, value, options]);
    const response = await this.rpc("set", {
      key,
      value: this.encodeClientValue(value),
      hasTtl: options.ttl !== undefined,
      ttlMs: options.ttl ?? 0
    });
    return response.affected;
  }

  async get(key: string): Promise<any> {
    const response = await this.rpc("get", { key });
    return response.found ? this.decodeClientValue(response.value) : undefined;
  }

  async del(key: string, options?: { type?: string }): Promise<number> {
    // The typed Delete message carries only the key; a type filter goes through Invoke.
    if (options?.type !== undefined) return this.invoke("del", [key, options]);
    return (await this.rpc("delete", { key })).affected;
  }

  async exists(key: string): Promise<boolean> {
    return (await this.rpc("exists", { key })).exists;
  }

  async incr(key: string, num = 1): Promise<number> {
    return (await this.rpc("incr", { key, amount: num })).value;
  }

  async expire(key: string, ttl: number): Promise<boolean> {
    return (await this.rpc("expire", { key, ttlMs: ttl })).value;
  }

  async ttl(key: string): Promise<number> {
    return (await this.rpc("ttl", { key })).ttlMs;
  }

  async persist(key: string): Promise<boolean> {
    return (await this.rpc("persist", { key })).value;
  }

  async mget(keys: string[]): Promise<any[]> {
    const response = await this.rpc("mGet", { keys });
    return response.values.map((item: any) => item.found ? this.decodeClientValue(item.value) : undefined);
  }

  async mset(entries: MSetEntry[]): Promise<number> {
    const normalized = entries.map((entry) => Array.isArray(entry)
      ? { key: entry[0], value: entry[1], ttl: undefined }
      : { key: entry.key, value: entry.value, ttl: entry.ttl });
    const request = normalized.map((entry) => ({
      key: entry.key,
      value: this.encodeClientValue(entry.value),
      hasTtl: entry.ttl !== undefined,
      ttlMs: entry.ttl ?? 0
    }));
    return (await this.rpc("mSet", { entries: request })).affected;
  }

  async mdelete(keys: string[]): Promise<number> {
    return (await this.rpc("mDelete", { keys })).affected;
  }

  async batch(operations: BatchOperation[]): Promise<number> {
    // Through Call, so the server validates operation types like every other transport.
    return this.invoke("batch", [operations]);
  }

  async hset(name: string, key: string, value: any, options: SetOptions = {}): Promise<number> {
    return (await this.rpc("hashSet", {
      name,
      field: key,
      value: this.encodeClientValue(value),
      hasTtl: options.ttl !== undefined,
      ttlMs: options.ttl ?? 0
    })).affected;
  }

  async hget(name: string, key: string): Promise<any> {
    const response = await this.rpc("hashGet", { name, field: key });
    return response.found ? this.decodeClientValue(response.value) : undefined;
  }

  async hdel(name: string, key: string): Promise<number> {
    return (await this.rpc("hashDelete", { name, field: key })).affected;
  }

  async zset(name: string, key: string, score: number, options: SetOptions = {}): Promise<number> {
    return (await this.rpc("zSet", {
      name,
      member: key,
      score,
      hasTtl: options.ttl !== undefined,
      ttlMs: options.ttl ?? 0
    })).affected;
  }

  async zget(name: string, key: string): Promise<any> {
    const response = await this.rpc("zGet", { name, member: key });
    return response.found ? this.decodeClientValue(response.value) : undefined;
  }

  async zdel(name: string, key: string): Promise<number> {
    return (await this.rpc("zDelete", { name, member: key })).affected;
  }

  /** Runs a catalog operation through the generic Call RPC (SSDiskDB JSON wire format). */
  private async invoke(method: string, args: unknown[]): Promise<any> {
    const response = await this.rpc("call", { method, argsJson: JSON.stringify(toWire(args)) });
    return fromWire(JSON.parse(response.resultJson || "{\"$ssdb\":\"undefined\"}"));
  }

  private unsupported(method: string): never {
    throw new Error(`${method} is not implemented by the gRPC transport yet`);
  }

  async setnx(...args: any[]): Promise<number> { return this.invoke("setnx", args); }
  async getset(...args: any[]): Promise<any> { return this.invoke("getset", args); }
  async append(...args: any[]): Promise<number> { return this.invoke("append", args); }
  async strlen(...args: any[]): Promise<number> { return this.invoke("strlen", args); }
  async unlink(...args: any[]): Promise<number> { return this.invoke("unlink", args); }
  async expireat(...args: any[]): Promise<boolean> { return this.invoke("expireat", args); }
  async pexpire(...args: any[]): Promise<boolean> { return this.invoke("pexpire", args); }
  async pttl(...args: any[]): Promise<number> { return this.invoke("pttl", args); }
  async type(...args: any[]): Promise<string> { return this.invoke("type", args); }
  async rename(...args: any[]): Promise<void> { return this.invoke("rename", args); }
  async renamenx(...args: any[]): Promise<boolean> { return this.invoke("renamenx", args); }
  async keys(...args: any[]): Promise<string[]> { return this.invoke("keys", args); }
  async scanKeys(...args: any[]): Promise<any> { return this.invoke("scanKeys", args); }
  async randomkey(...args: any[]): Promise<string | undefined> { return this.invoke("randomkey", args); }
  async dbsize(...args: any[]): Promise<number> { return this.invoke("dbsize", args); }
  async flushall(...args: any[]): Promise<void> { return this.invoke("flushall", args); }
  async msetnx(...args: any[]): Promise<number> { return this.invoke("msetnx", args); }
  async decr(...args: any[]): Promise<number> { return this.invoke("decr", args); }
  async incrby(...args: any[]): Promise<number> { return this.invoke("incrby", args); }
  async decrby(...args: any[]): Promise<number> { return this.invoke("decrby", args); }
  async hgetall(...args: any[]): Promise<Record<string, any>> { return this.invoke("hgetall", args); }
  async hmget(...args: any[]): Promise<any[]> { return this.invoke("hmget", args); }
  async hmset(...args: any[]): Promise<number> { return this.invoke("hmset", args); }
  async hexists(...args: any[]): Promise<boolean> { return this.invoke("hexists", args); }
  async hlen(...args: any[]): Promise<number> { return this.invoke("hlen", args); }
  async hkeys(...args: any[]): Promise<string[]> { return this.invoke("hkeys", args); }
  async hvals(...args: any[]): Promise<any[]> { return this.invoke("hvals", args); }
  async hincrby(...args: any[]): Promise<number> { return this.invoke("hincrby", args); }
  async zrem(...args: any[]): Promise<number> { return this.invoke("zrem", args); }
  async zrange(...args: any[]): Promise<any> { return this.invoke("zrange", args); }
  async zrevrange(...args: any[]): Promise<any> { return this.invoke("zrevrange", args); }
  async zrangebyscore(...args: any[]): Promise<any> { return this.invoke("zrangebyscore", args); }
  async zrevrangebyscore(...args: any[]): Promise<any> { return this.invoke("zrevrangebyscore", args); }
  async zrevrank(...args: any[]): Promise<number | undefined> { return this.invoke("zrevrank", args); }
  async zcount(...args: any[]): Promise<number> { return this.invoke("zcount", args); }
  async zincrby(...args: any[]): Promise<number> { return this.invoke("zincrby", args); }
  async zremrangebyscore(...args: any[]): Promise<number> { return this.invoke("zremrangebyscore", args); }
  async atomic(...args: any[]): Promise<any> { return this.invoke("atomic", args); }
  async cas(...args: any[]): Promise<boolean> { return this.invoke("cas", args); }
  async rateLimit(...args: any[]): Promise<any> { return this.invoke("rateLimit", args); }
  async zrank(...args: any[]): Promise<number | undefined> { return this.invoke("zrank", args); }
  async zscore(...args: any[]): Promise<number | undefined> { return this.invoke("zscore", args); }
  async zcard(...args: any[]): Promise<number> { return this.invoke("zcard", args); }
  async lpush(...args: any[]): Promise<number> { return this.invoke("lpush", args); }
  async rpush(...args: any[]): Promise<number> { return this.invoke("rpush", args); }
  async lpop(...args: any[]): Promise<any> { return this.invoke("lpop", args); }
  async rpop(...args: any[]): Promise<any> { return this.invoke("rpop", args); }
  async lrange(...args: any[]): Promise<any[]> { return this.invoke("lrange", args); }
  async llen(...args: any[]): Promise<number> { return this.invoke("llen", args); }
  async lindex(...args: any[]): Promise<any> { return this.invoke("lindex", args); }
  async sadd(...args: any[]): Promise<number> { return this.invoke("sadd", args); }
  async srem(...args: any[]): Promise<number> { return this.invoke("srem", args); }
  async smembers(...args: any[]): Promise<any[]> { return this.invoke("smembers", args); }
  async sismember(...args: any[]): Promise<boolean> { return this.invoke("sismember", args); }
  async scard(...args: any[]): Promise<number> { return this.invoke("scard", args); }
  async multi(): Promise<true> { return this.unsupported("MULTI"); }
  async exec(): Promise<any[]> { return this.unsupported("EXEC"); }
  async discard(): Promise<true> { return this.unsupported("DISCARD"); }
  async watch(): Promise<true> { return this.unsupported("WATCH"); }
  async unwatch(): Promise<true> { return this.unsupported("UNWATCH"); }
  /** Publishes on a subject; returns how many subscribers received it. */
  async publish(subject: string, message: string): Promise<number> {
    return (await this.rpc("publish", { subject, payload: Buffer.from(message) })).receivers;
  }
  /** Sends a request and waits for one reply (request/reply). */
  async request(subject: string, message: string, options: { timeoutMs?: number } = {}): Promise<string> {
    const wait = options.timeoutMs ?? 5000;
    const reply = await this.rpc("request", { subject, payload: Buffer.from(message), timeoutMs: wait }, wait + 2000);
    return Buffer.from(reply.payload).toString();
  }
  /** Receives messages on a subject (NATS rules: "*" one token, ">" the rest). */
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
  private async listen(subject: string, deliver: (m: { subject: string; message: string; replyTo?: string }) => void): Promise<PubSubSubscription> {
    if (this.closed) throw new Error("gRPC client is closed");
    const stream = this.client.subscribe({ subjects: [subject] }, this.metadata);
    // The server sends its headers once the subscription is registered.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, this.timeoutMs);
      stream.once("metadata", () => { clearTimeout(timer); resolve(); });
      stream.once("error", (error: grpc.ServiceError) => { clearTimeout(timer); reject(new Error(error.details || error.message)); });
    });
    stream.on("data", (m: any) => deliver({ subject: m.subject, message: Buffer.from(m.payload).toString(), replyTo: m.replyTo || undefined }));
    stream.on("error", () => undefined);
    const set = this.subscriptions.get(subject) ?? new Set();
    this.subscriptions.set(subject, set);
    const subscription: PubSubSubscription = { unsubscribe: () => { stream.cancel(); set.delete(subscription); } };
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
  async pubsubChannels(): Promise<string[]> { return this.unsupported("PUBSUB CHANNELS"); }
  async pubsubNumsub(): Promise<number> { return this.unsupported("PUBSUB NUMSUB"); }
  async setbit(...args: any[]): Promise<number> { return this.invoke("setbit", args); }
  async getbit(...args: any[]): Promise<number> { return this.invoke("getbit", args); }
  async bitcount(...args: any[]): Promise<number> { return this.invoke("bitcount", args); }
  async bitop(...args: any[]): Promise<number> { return this.invoke("bitop", args); }
  async bitfield(...args: any[]): Promise<Array<number | null>> { return this.invoke("bitfield", args); }
  async pfadd(...args: any[]): Promise<number> { return this.invoke("pfadd", args); }
  async pfcount(...args: any[]): Promise<number> { return this.invoke("pfcount", args); }
  async pfmerge(...args: any[]): Promise<number> { return this.invoke("pfmerge", args); }
  async geoadd(...args: any[]): Promise<number> { return this.invoke("geoadd", args); }
  async geodist(...args: any[]): Promise<number | undefined> { return this.invoke("geodist", args); }
  async geosearch(...args: any[]): Promise<string[]> { return this.invoke("geosearch", args); }
  async xadd(...args: any[]): Promise<string> { return this.invoke("xadd", args); }
  async xrange(...args: any[]): Promise<Array<{ id: string; fields: Record<string, any> }>> { return this.invoke("xrange", args); }
  async xread(...args: any[]): Promise<Array<{ key: string; entries: Array<{ id: string; fields: Record<string, any> }> }>> { return this.invoke("xread", args); }
  async jsonset(...args: any[]): Promise<true> { return this.invoke("jsonset", args); }
  async jsonget(...args: any[]): Promise<any> { return this.invoke("jsonget", args); }
  async jsondel(...args: any[]): Promise<number> { return this.invoke("jsondel", args); }

  async scan(options: ScanOptions = {}): Promise<ScanResult> {
    return this.invoke("scan", [options]);
  }

  async *streamScan(options: ScanOptions = {}): AsyncIterable<{ key: string; value: any }> {
    const stream = this.client.streamScan({
      prefix: options.prefix ?? "",
      limit: options.limit ?? 500,
      cursor: options.cursor ?? ""
    }, this.metadata, { deadline: Date.now() + this.timeoutMs });
    for await (const entry of stream as AsyncIterable<any>) {
      yield { key: entry.key, value: this.decodeClientValue(entry.value) };
    }
  }

  async stats(): Promise<StatsSnapshot> {
    return this.rpc("stats", {});
  }


  // --- 1.0 helpers (step 12.9): any operation, queues, topics, locks, leader election.
  /** Runs any engine operation by name, e.g. call("queueCounts", "emails"). */
  async call(operation: string, ...args: unknown[]): Promise<any> { return this.invoke(operation, args); }
  private get caller(): Caller { return (operation, args) => this.invoke(operation, args); }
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
    this.closed = true;
    this.client.close();
  }
}
import { Buffer } from "node:buffer";
