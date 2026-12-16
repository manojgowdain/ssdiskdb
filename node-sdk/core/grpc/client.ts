import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import type { SSDiskDBClient, SetOptions, MSetEntry, BatchOperation, ScanOptions, ScanResult, KeyPageOptions, KeyPageResult } from "../index.ts";
import { StatsSnapshot } from "../metrics.ts";
import { SSDISKDB_PROTO_JSON } from "./proto-schema.generated.ts";
import { decodeValue, encodeValue } from "./value.ts";
import { fromWire, toWire } from "../wire-json.ts";
import type { DashboardTlsOptions } from "../../dashboard/server.ts";
import type { PubSubSubscription } from "../pubsub.ts";
import type { RespServerOptions } from "../resp/server.ts";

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
  private dashboardServer: any;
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
    const response = await this.call("handshake", { serverId: this.options.serverId });
    if (!response.accepted) throw new Error("gRPC server rejected the client handshake");
  }

  private call(method: string, request: any): Promise<any> {
    if (this.closed) return Promise.reject(new Error("gRPC client is closed"));
    return new Promise((resolve, reject) => {
      this.client[method](request, this.metadata, { deadline: Date.now() + this.timeoutMs }, (error: grpc.ServiceError | null, response: any) => {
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
    const response = await this.call("set", {
      key,
      value: this.encodeClientValue(value),
      hasTtl: options.ttl !== undefined,
      ttlMs: options.ttl ?? 0
    });
    return response.affected;
  }

  async get(key: string): Promise<any> {
    const response = await this.call("get", { key });
    return response.found ? this.decodeClientValue(response.value) : undefined;
  }

  async del(key: string, options?: { type?: string }): Promise<number> {
    // The typed Delete message carries only the key; a type filter goes through Invoke.
    if (options?.type !== undefined) return this.invoke("del", [key, options]);
    return (await this.call("delete", { key })).affected;
  }

  async exists(key: string): Promise<boolean> {
    return (await this.call("exists", { key })).exists;
  }

  async incr(key: string, num = 1): Promise<number> {
    return (await this.call("incr", { key, amount: num })).value;
  }

  async expire(key: string, ttl: number): Promise<boolean> {
    return (await this.call("expire", { key, ttlMs: ttl })).value;
  }

  async ttl(key: string): Promise<number> {
    return (await this.call("ttl", { key })).ttlMs;
  }

  async persist(key: string): Promise<boolean> {
    return (await this.call("persist", { key })).value;
  }

  async mget(keys: string[]): Promise<any[]> {
    const response = await this.call("mGet", { keys });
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
    return (await this.call("mSet", { entries: request })).affected;
  }

  async mdelete(keys: string[]): Promise<number> {
    return (await this.call("mDelete", { keys })).affected;
  }

  async batch(operations: BatchOperation[]): Promise<number> {
    // Through Call, so the server validates operation types like every other transport.
    return this.invoke("batch", [operations]);
  }

  async hset(name: string, key: string, value: any, options: SetOptions = {}): Promise<number> {
    return (await this.call("hashSet", {
      name,
      field: key,
      value: this.encodeClientValue(value),
      hasTtl: options.ttl !== undefined,
      ttlMs: options.ttl ?? 0
    })).affected;
  }

  async hget(name: string, key: string): Promise<any> {
    const response = await this.call("hashGet", { name, field: key });
    return response.found ? this.decodeClientValue(response.value) : undefined;
  }

  async hdel(name: string, key: string): Promise<number> {
    return (await this.call("hashDelete", { name, field: key })).affected;
  }

  async zset(name: string, key: string, score: number, options: SetOptions = {}): Promise<number> {
    return (await this.call("zSet", {
      name,
      member: key,
      score,
      hasTtl: options.ttl !== undefined,
      ttlMs: options.ttl ?? 0
    })).affected;
  }

  async zget(name: string, key: string): Promise<any> {
    const response = await this.call("zGet", { name, member: key });
    return response.found ? this.decodeClientValue(response.value) : undefined;
  }

  async zdel(name: string, key: string): Promise<number> {
    return (await this.call("zDelete", { name, member: key })).affected;
  }

  /** Runs a catalog operation through the generic Call RPC (SSDiskDB JSON wire format). */
  private async invoke(method: string, args: unknown[]): Promise<any> {
    const response = await this.call("call", { method, argsJson: JSON.stringify(toWire(args)) });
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
  async publish(): Promise<number> { return this.unsupported("PUBLISH"); }
  async subscribe(): Promise<PubSubSubscription> { return this.unsupported("SUBSCRIBE"); }
  async unsubscribe(): Promise<number> { return this.unsupported("UNSUBSCRIBE"); }
  async psubscribe(): Promise<PubSubSubscription> { return this.unsupported("PSUBSCRIBE"); }
  async punsubscribe(): Promise<number> { return this.unsupported("PUNSUBSCRIBE"); }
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

  async getAllKeys(): Promise<Array<{ key: string; value: any }>> {
    const response = await this.call("getAllKeys", {});
    return response.entries.map((entry: any) => ({ key: entry.key, value: this.decodeClientValue(entry.value) }));
  }

  async getAllKeysPage(options: KeyPageOptions = {}): Promise<KeyPageResult> {
    const response = await this.call("getAllKeysPage", {
      cursor: options.cursor ?? "",
      limit: options.limit ?? 100,
      search: options.search ?? "",
      type: options.type ?? "",
      namespace: options.namespace ?? ""
    });
    return {
      cursor: response.hasMore ? response.cursor : null,
      entries: response.entries.map((entry: any) => ({ key: entry.key, value: this.decodeClientValue(entry.value) }))
    };
  }

  async stats(): Promise<StatsSnapshot> {
    return this.call("stats", {});
  }

  async flush(): Promise<void> {
    await this.call("flush", {});
  }

  async startDashboard(port = 8971, tls?: DashboardTlsOptions): Promise<void> {
    if (this.dashboardServer) return;
    const { startDashboardServer } = await import("../../dashboard/server.ts");
    this.dashboardServer = await startDashboardServer(this, port, async () => ({ username: "admin", passwordHash: "" }), tls);
  }

  async close(): Promise<void> {
    if (this.dashboardServer) {
      await this.dashboardServer.close();
      this.dashboardServer = undefined;
    }
    this.closed = true;
    this.client.close();
  }

  async setCredentials(): Promise<void> {
    throw new Error("Method not supported on a remote client connection");
  }

  async getCredentials(): Promise<{ username: string; passwordHash: string }> {
    throw new Error("Method not supported on a remote client connection");
  }

  async startGrpcServer(): Promise<string> {
    throw new Error("Cannot start a gRPC server from a remote connection");
  }
  async startRespServer(_options?: RespServerOptions): Promise<string> {
    throw new Error("Cannot start a RESP server from a remote connection");
  }
}
import { Buffer } from "node:buffer";
