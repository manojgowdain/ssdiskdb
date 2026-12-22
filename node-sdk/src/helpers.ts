// Job queues, event topics, locks and leader election for the remote client
// (Phase 12, step 12.9). Each helper is a thin layer over the engine's 1.0
// operations (queueAdd, xreadgroup, lockAcquire, ...), called through the
// client's generic call(), so it works the same over gRPC and HTTP.

/** Runs one engine operation. */
export type Caller = (operation: string, args: unknown[]) => Promise<any>;

/** A worker loop started by `process()` or `consume()`. */
export interface Worker {
  /** Stops taking new work and waits for the work in hand to finish. */
  stop(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const randomId = () => Math.random().toString(36).slice(2, 10);

// ----------------------------------------------------------------- queues

export interface QueueAddOptions {
  /** Milliseconds before the job may run. */
  delay?: number;
  /** Lower runs first. */
  priority?: number;
  /** Times the job may run before it is dead (default 1). */
  attempts?: number;
  /** Wait between attempts: milliseconds, or `{ type: "exponential", delay }`. */
  backoff?: number | { type: "fixed" | "exponential"; delay: number };
  /** Your own ID: adding an ID that exists adds nothing. */
  jobId?: string;
  /** Repeat every N ms or on a five-field UTC cron schedule. */
  repeat?: { every?: number; cron?: string; limit?: number };
}

export type JobState = "waiting" | "delayed" | "active" | "completed" | "dead";

export interface QueueJob<T = any> {
  id: string;
  data: T;
  state: JobState;
  priority: number;
  attempts: number;
  attemptsMade: number;
  createdAt: number;
  runAt: number;
  startedAt: number | null;
  worker: string | null;
  leaseUntil: number | null;
  progress: any;
  result: any;
  error: string | null;
  finishedAt: number | null;
  repeatKey: string | null;
}

export interface QueueCounts {
  waiting: number; delayed: number; active: number; completed: number; dead: number; paused: boolean; repeats: number;
}

export interface ProcessOptions {
  /** Jobs handled at once (default 1). */
  concurrency?: number;
  /** How long a job is held before it counts as failed (default 30 000 ms). */
  visibility?: number;
  /** This worker's name (default a random one). */
  worker?: string;
  /** How long one reserve call waits for a job (default 5 000 ms). */
  block?: number;
  /** Called when the loop cannot reach the server; it retries after a second. */
  onError?: (error: unknown) => void;
}

/** What a job handler can do while it runs. */
export interface JobControl {
  /** Records progress (any value). */
  progress(value: unknown): Promise<void>;
  /** Holds the job longer. */
  extend(ms: number): Promise<boolean>;
}

/** A job queue: `db.queue("emails")`. */
export class Queue<T = any> {
  constructor(private readonly call: Caller, readonly name: string) {}

  /** Adds a job; returns its ID (or the repeat key). */
  add(data: T, options: QueueAddOptions = {}): Promise<string> { return this.call("queueAdd", [this.name, data, options]); }
  /** Takes up to `count` ready jobs for `worker`, each held for `visibility` ms; `block` waits for one. */
  reserve(worker: string, options: { count?: number; visibility?: number; block?: number } = {}): Promise<QueueJob<T>[]> {
    return this.call("queueReserve", [this.name, worker, options]);
  }
  /** Marks an active job done; false if it was no longer active. */
  ack(id: string, result?: unknown): Promise<boolean> { return this.call("queueAck", result === undefined ? [this.name, id] : [this.name, id, result]); }
  /** Fails this attempt: `"waiting"` or `"delayed"` (retry) or `"dead"`; null if it was not active. */
  fail(id: string, error: string): Promise<JobState | null> { return this.call("queueFail", [this.name, id, error]); }
  extend(id: string, ms: number): Promise<boolean> { return this.call("queueExtend", [this.name, id, ms]); }
  async progress(id: string, value: unknown): Promise<void> { await this.call("queueProgress", [this.name, id, value]); }
  async get(id: string): Promise<QueueJob<T> | null> { return (await this.call("queueGet", [this.name, id])) ?? null; }
  list(state: JobState, options: { start?: number; count?: number } = {}): Promise<QueueJob<T>[]> {
    return this.call("queueList", [this.name, state, options]);
  }
  counts(): Promise<QueueCounts> { return this.call("queueCounts", [this.name]); }
  async pause(): Promise<void> { await this.call("queuePause", [this.name]); }
  async resume(): Promise<void> { await this.call("queueResume", [this.name]); }
  /** At most `max` job starts per `per` ms; null removes the limit. */
  async rateLimit(limit: { max: number; per: number } | null): Promise<void> { await this.call("queueRateLimit", [this.name, limit]); }
  async keep(limits: { completed?: number; dead?: number }): Promise<void> { await this.call("queueKeep", [this.name, limits]); }
  retry(id: string): Promise<boolean> { return this.call("queueRetry", [this.name, id]); }
  remove(id: string): Promise<boolean> { return this.call("queueRemove", [this.name, id]); }
  delete(): Promise<boolean> { return this.call("queueDelete", [this.name]); }
  repeats(): Promise<Array<{ key: string; every: number | null; cron: string | null; limit: number | null; next: number | null; runs: number }>> {
    return this.call("queueRepeats", [this.name]);
  }

  /**
   * Runs `handler` for each job: its return value acks the job (as the
   * result), a thrown error fails the attempt. Returns a worker to stop.
   */
  process(handler: (job: QueueJob<T>, control: JobControl) => unknown | Promise<unknown>, options: ProcessOptions = {}): Worker {
    const worker = options.worker ?? `worker-${randomId()}`;
    const visibility = options.visibility ?? 30_000;
    const block = options.block ?? 5_000;
    let stopped = false;
    const slot = async () => {
      while (!stopped) {
        let jobs: QueueJob<T>[];
        try {
          jobs = await this.reserve(worker, { count: 1, visibility, block });
        } catch (error) {
          if (stopped) return;
          options.onError?.(error);
          await sleep(1000);
          continue;
        }
        for (const job of jobs) {
          const control: JobControl = { progress: (v) => this.progress(job.id, v), extend: (ms) => this.extend(job.id, ms) };
          try {
            const result = await handler(job, control);
            await this.ack(job.id, result === undefined ? undefined : result);
          } catch (error) {
            await this.fail(job.id, error instanceof Error ? error.message : String(error)).catch(options.onError);
          }
        }
      }
    };
    const slots = Array.from({ length: Math.max(1, options.concurrency ?? 1) }, slot);
    return { stop: async () => { stopped = true; await Promise.allSettled(slots); } };
  }
}

// ----------------------------------------------------------------- topics

export interface StreamEntry<F = Record<string, any>> { id: string; fields: F }

export interface ConsumeOptions {
  /** This consumer's name (default a random one). */
  consumer?: string;
  /** Entries per read (default 10). */
  count?: number;
  /** How long one read waits (default 5 000 ms). */
  block?: number;
  /** Ack each entry after the handler returns (default true). */
  autoAck?: boolean;
  /** Create the group (from new entries, "$") if it does not exist (default true). */
  create?: boolean;
  onError?: (error: unknown) => void;
}

/** A consumer group of a topic: `db.topic("orders").group("billing")`. */
export class TopicGroup<F = Record<string, any>> {
  constructor(private readonly call: Caller, readonly topic: string, readonly name: string) {}

  /** Creates the group, reading from `start` ("$" new entries, "0-0" everything); false if it exists. */
  async create(start = "$"): Promise<boolean> {
    try {
      return await this.call("xgroupCreate", [this.topic, this.name, start, { mkstream: true }]);
    } catch (error) {
      if (String((error as Error)?.message).includes("BUSYGROUP")) return false;
      throw error;
    }
  }
  /** New entries for `consumer` (`">"`), or its pending ones from `id`. */
  async read(consumer: string, options: { count?: number; block?: number; noack?: boolean; id?: string } = {}): Promise<StreamEntry<F>[]> {
    const { id = ">", ...rest } = options;
    const result = await this.call("xreadgroup", [this.name, consumer, { [this.topic]: id }, rest]);
    return result?.[0]?.entries ?? [];
  }
  ack(ids: string | string[]): Promise<number> { return this.call("xack", [this.topic, this.name, Array.isArray(ids) ? ids : [ids]]); }
  pending(): Promise<{ count: number; first: string | null; last: string | null; consumers: Array<{ name: string; pending: number }> }> {
    return this.call("xpending", [this.topic, this.name]);
  }
  /** Takes over entries idle for at least `minIdle` ms. */
  claimIdle(consumer: string, minIdle: number, options: { start?: string; count?: number } = {}): Promise<{ next: string; entries: StreamEntry<F>[]; deleted: string[] }> {
    return this.call("xautoclaim", [this.topic, this.name, consumer, minIdle, options.start ?? "0-0", { count: options.count }]);
  }
  /** Moves the group: replay from a time (Date or ms), an ID, "0-0" (everything) or "$" (only new). */
  async setPosition(from: Date | number | string): Promise<void> {
    const id = typeof from === "string" ? from : `${from instanceof Date ? from.getTime() : from}-0`;
    await this.call("xgroupSetId", [this.topic, this.name, id]);
  }
  destroy(): Promise<boolean> { return this.call("xgroupDestroy", [this.topic, this.name]); }

  /** Runs `handler` for each new entry, acking it afterwards unless `autoAck` is false. */
  consume(handler: (entry: StreamEntry<F>) => unknown | Promise<unknown>, options: ConsumeOptions = {}): Worker {
    const consumer = options.consumer ?? `consumer-${randomId()}`;
    let stopped = false;
    const loop = (async () => {
      if (options.create !== false) await this.create().catch(options.onError);
      while (!stopped) {
        let entries: StreamEntry<F>[];
        try {
          entries = await this.read(consumer, { count: options.count ?? 10, block: options.block ?? 5_000 });
        } catch (error) {
          if (stopped) return;
          options.onError?.(error);
          await sleep(1000);
          continue;
        }
        for (const entry of entries) {
          try {
            await handler(entry);
            if (options.autoAck !== false) await this.ack(entry.id);
          } catch (error) {
            options.onError?.(error); // not acked: stays pending, claimIdle can take it over
          }
        }
      }
    })();
    return { stop: async () => { stopped = true; await loop; } };
  }
}

/** An event topic (a stream): `db.topic("orders")`. */
export class Topic<F = Record<string, any>> {
  constructor(private readonly call: Caller, readonly name: string) {}

  /** Appends an event; returns its ID (`<ms>-<seq>`). */
  publish(fields: F): Promise<string> { return this.call("xadd", [this.name, fields]); }
  /** Entries between two IDs (inclusive; "-" and "+" are the ends). */
  range(start = "-", end = "+", count?: number): Promise<StreamEntry<F>[]> { return this.call("xrange", count === undefined ? [this.name, start, end] : [this.name, start, end, count]); }
  /** Entries from a point in time (Date or ms) onwards. */
  replay(from: Date | number, count?: number): Promise<StreamEntry<F>[]> {
    return this.range(`${from instanceof Date ? from.getTime() : from}-0`, "+", count);
  }
  length(): Promise<number> { return this.call("xlen", [this.name]); }
  /** Removes old entries: `{ maxlen }`, `{ minid }` or `{ maxage }` (ms). */
  trim(rule: { maxlen: number } | { minid: string } | { maxage: number }): Promise<number> { return this.call("xtrim", [this.name, rule]); }
  groups(): Promise<Array<{ name: string; consumers: number; pending: number; lastDeliveredId: string; lag: number | null }>> {
    return this.call("xinfoGroups", [this.name]);
  }
  group(name: string): TopicGroup<F> { return new TopicGroup<F>(this.call, this.name, name); }
}

// ------------------------------------------------------------------ locks

export interface Lease { token: number; expiresAt: number }

export interface LockOptions {
  /** Lease length in ms (default 30 000). */
  ttl?: number;
  /** Holders at once (a semaphore; default 1). */
  limit?: number;
  /** "read" holders share the lock; "write" (default) is exclusive. */
  mode?: "read" | "write";
  /** This holder's name (default a random one per Lock object). */
  owner?: string;
}

/** A distributed lock: `db.lock("invoice-42")`. */
export class Lock {
  readonly owner: string;
  private readonly ttl: number;
  constructor(private readonly call: Caller, readonly name: string, private readonly options: LockOptions = {}) {
    this.owner = options.owner ?? `owner-${randomId()}`;
    this.ttl = options.ttl ?? 30_000;
  }
  /** Takes the lock, waiting up to `wait` ms; null when it is still taken. */
  acquire(wait = 0): Promise<Lease | null> {
    const { owner: _owner, ...rest } = this.options;
    return this.call("lockAcquire", [this.name, this.owner, { ...rest, ttl: this.ttl, ...(wait > 0 ? { block: wait } : {}) }]);
  }
  /** Extends the lease; null when it was lost. */
  renew(ttl = this.ttl): Promise<Lease | null> { return this.call("lockRenew", [this.name, this.owner, ttl]); }
  release(): Promise<boolean> { return this.call("lockRelease", [this.name, this.owner]); }
  /** Whether `token` is still a current lease of this lock (a fencing check). */
  isValid(token: number): Promise<boolean> { return this.call("lockValid", [this.name, token]); }
  info(): Promise<{ fence: number; holders: Array<{ owner: string; token: number; mode: string; acquiredAt: number; expiresAt: number }> }> {
    return this.call("lockInfo", [this.name]);
  }
}

/**
 * Runs `fn` while holding lock `name`, renewing the lease in the background
 * and releasing it afterwards. Throws if the lock stays taken for `wait` ms.
 */
export async function withLock<R>(call: Caller, name: string, fn: (lease: Lease) => R | Promise<R>, options: LockOptions & { wait?: number } = {}): Promise<R> {
  const { wait = 10_000, ...lockOptions } = options;
  const lock = new Lock(call, name, lockOptions);
  const lease = await lock.acquire(wait);
  if (!lease) throw new Error(`Lock "${name}" is held by someone else (waited ${wait} ms)`);
  const ttl = lockOptions.ttl ?? 30_000;
  const timer = setInterval(() => { lock.renew().catch(() => undefined); }, Math.max(50, Math.floor(ttl / 3)));
  try {
    return await fn(lease);
  } finally {
    clearInterval(timer);
    await lock.release().catch(() => undefined);
  }
}

/** Leader election that keeps campaigning: `db.electLeader("nightly-report")`. */
export interface Election {
  /** Whether this candidate is the leader now. */
  readonly isLeader: boolean;
  /** The fencing token of the current leadership, or null. */
  readonly token: number | null;
  /** Stops campaigning and steps down. */
  stop(): Promise<void>;
}

export function electLeader(call: Caller, group: string, options: { candidate?: string; ttl?: number; onChange?: (isLeader: boolean) => void } = {}): Election {
  const candidate = options.candidate ?? `candidate-${randomId()}`;
  const ttl = options.ttl ?? 15_000;
  let lease: Lease | null = null;
  let stopped = false;
  const campaign = async () => {
    try {
      const next: Lease | null = await call("leaderElect", [group, candidate, { ttl }]);
      const was = lease !== null;
      lease = next;
      if (was !== (next !== null)) options.onChange?.(next !== null);
    } catch {
      if (lease && Date.now() >= lease.expiresAt) { lease = null; options.onChange?.(false); }
    }
  };
  const first = campaign();
  const timer = setInterval(() => { if (!stopped) void campaign(); }, Math.max(50, Math.floor(ttl / 3)));
  return {
    get isLeader() { return lease !== null && Date.now() < lease.expiresAt; },
    get token() { return lease?.token ?? null; },
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await first;
      if (lease) await call("leaderResign", [group, candidate]).catch(() => undefined);
      lease = null;
    }
  };
}
