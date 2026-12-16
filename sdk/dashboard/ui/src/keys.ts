import type { KeyEntry } from "./api";

export const KEY_TYPES = ["string", "hash", "zset", "list", "set", "exact-set", "geospatial", "stream", "json", "ratelimit"] as const;

const TYPE_LABELS: Record<string, string> = { zset: "sorted set", pf: "exact-set", geo: "geospatial", ratelimit: "rate limit" };

/** The stored value of a rate-limit key: when the bucket is full again (tat) and the settings last used. */
export interface RateLimitValue { tat: number; limit: number; period: number; burst: number }

export function isRateLimitValue(value: unknown): value is RateLimitValue {
  const record = value as Record<string, unknown> | null;
  return typeof record === "object" && record !== null && ["tat", "limit", "period", "burst"].every((name) => typeof record[name] === "number");
}

/** "2 s", "0.6 s", "3 min". */
function shortTime(ms: number): string {
  if (ms >= 120_000) return `${Math.round(ms / 60_000)} min`;
  return `${ms < 10_000 ? Number((ms / 1000).toFixed(1)) : Math.round(ms / 1000)} s`;
}

/** "87 of 100 left · full in 8 s", or "0 of 100 left · next in 0.6 s": the same arithmetic as the server's rateLimit. */
export function rateLimitSummary(value: RateLimitValue, now: number): string {
  const emission = value.period / value.limit;
  const ahead = Math.max(0, value.tat - now);
  const remaining = Math.min(value.burst, Math.max(0, Math.floor((emission * value.burst - ahead) / emission)));
  const left = `${remaining} of ${value.burst} left`;
  if (ahead === 0) return left;
  if (remaining > 0) return `${left} · full in ${shortTime(ahead)}`;
  return `${left} · next in ${shortTime(Math.max(0, ahead + emission - emission * value.burst))}`;
}

/** The storage report and the key list name a few types differently; people see one name. */
export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

const unescapeName = (name: string) => name.replace(/%3A/g, ":").replace(/%25/g, "%");

/**
 * The key name the API takes, including a server's namespace prefix. Rows show
 * names without the prefix, so writing to `entry.key` would hit another key.
 */
export function logicalName(rawKey: string): string {
  const rest = rawKey.slice(rawKey.indexOf(":") + 1);
  return /^[hz]:/.test(rawKey) ? unescapeName(rest.slice(0, rest.indexOf(":"))) : rest;
}

/** True when the row is one field or member, so an expiry change reaches further than the row. */
export function isPartOfKey(entry: Pick<KeyEntry, "type">): boolean {
  return entry.type === "hash" || entry.type === "zset";
}

/** Binary values arrive as {type:"Buffer", data:[...]}; saving that back would store the wrapper. */
export function hasBinary(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasBinary);
  const record = value as Record<string, unknown>;
  if (record.type === "Buffer" && Array.isArray(record.data)) return true;
  return Object.values(record).some(hasBinary);
}

export function isEditable(entry: KeyEntry): boolean {
  return ["string", "json", "hash"].includes(entry.type) && entry.value !== undefined && !hasBinary(entry.value);
}

/** Values are stored as JSON when they parse as JSON, otherwise as text. */
export function parseValue(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

export interface BulkResult<T> { done: T[]; failed: Array<{ item: T; error: unknown }> }

/** Runs `work` on every item, a few at a time. One failure doesn't stop the others. */
export async function runBulk<T>(items: readonly T[], work: (item: T) => Promise<unknown>, atOnce = 4): Promise<BulkResult<T>> {
  const result: BulkResult<T> = { done: [], failed: [] };
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift()!;
      try { await work(item); result.done.push(item); } catch (error) { result.failed.push({ item, error }); }
    }
  }));
  return result;
}

/** "1 key", "3 keys". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}
