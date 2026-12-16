/**
 * Key Encoder
 *
 * Centralized, deterministic key construction:
 *
 *   One record per key:  <kind>:<name>          kind is s, l, st, pf, geo, x or json
 *   Hash field:          h:<escaped name>:<field>
 *   ZSet member:         z:<escaped name>:<member>
 *   Remote client:       the name starts with client:<encoded serverId>: (see serverNamespacePrefix)
 *
 * In hash and sorted-set keys, '%' and ':' in the name are percent-encoded,
 * so the name ends at the first ':' and `hset("a:b", "c")` and
 * `hset("a", "b:c")` are different records. Escaping commutes with
 * concatenation, so every key whose name starts with a given prefix still
 * shares one storage prefix (storagePrefix). 0.3 folders are rewritten once
 * on open (migrateFieldKeys in index.ts).
 *
 * The TTL expiration index uses a separate, ordered namespace so LevelDB range
 * iteration over it is cheap and does not collide with data keys:
 *
 *   ttl/<expiresAt:019d>/<prefix>/<key>
 *
 * expiresAt is zero-padded to 19 digits (max uint64) so lexicographic order
 * equals chronological order. Range iteration from `ttl/000...` to the current
 * time yields exactly the expired entries, oldest first.
 */

import { Buffer } from "node:buffer";

export const PREFIX_STRING = "s";
export const PREFIX_HASH = "h";
export const PREFIX_ZSET = "z";
export const PREFIX_CLIENT = "client";
export const PREFIX_CONFIG = "config";
export const PREFIX_TTL_INDEX = "ttl";

export type Kind = "string" | "hash" | "zset";

export function dataKey(kind: Kind, name: string, key?: string): string {
  if (kind === "string") {
    return key === undefined ? `${PREFIX_STRING}:${name}` : `${PREFIX_STRING}:${name}:${key}`;
  }
  return key === undefined ? `${PREFIX_HASH}:${name}` : `${PREFIX_HASH}:${name}:${key}`;
}

/** The storage prefix of every data kind, in the order the dashboard lists them. */
export const DATA_PREFIXES: readonly string[] = ["s", "h", "z", "l", "st", "pf", "geo", "x", "json", "rl"];

/**
 * The logical-key prefix of a remote server's namespace: `client:<id>:`.
 * `%` and `:` in the ID are percent-encoded, so an ID such as `::1` (IPv6)
 * cannot be read as a shorter ID followed by part of a key.
 */
export function serverNamespacePrefix(serverId: string): string {
  return `${PREFIX_CLIENT}:${serverId.replace(/%/g, "%25").replace(/:/g, "%3A")}:`;
}

/** Reverses the encoding of {@link serverNamespacePrefix} for one ID segment. */
export function decodeServerId(encoded: string): string {
  return encoded.replace(/%3A/g, ":").replace(/%25/g, "%");
}

/** Escapes '%' and ':' in a hash or sorted-set name. */
export function escapeKeyName(name: string): string {
  return name.replace(/%/g, "%25").replace(/:/g, "%3A");
}

export function unescapeKeyName(escaped: string): string {
  return escaped.replace(/%3A/g, ":").replace(/%25/g, "%");
}

const FIELD_KINDS = new Set(["h", "z"]);

/**
 * The storage key of a record. For hashes and sorted sets, `field` names the
 * field or member; without it the result is the prefix shared by all of them.
 */
export function storageKey(kind: string, name: string, field?: string): string {
  if (FIELD_KINDS.has(kind)) return `${kind}:${escapeKeyName(name)}:${field ?? ""}`;
  return `${kind}:${name}`;
}

/** The storage prefix of every record of `kind` whose logical name starts with `namePrefix`. */
export function storagePrefix(kind: string, namePrefix: string): string {
  return FIELD_KINDS.has(kind) ? `${kind}:${escapeKeyName(namePrefix)}` : `${kind}:${namePrefix}`;
}

export interface ParsedStorageKey {
  kind: string;
  /** The logical key name, including any client:<id>: namespace prefix. */
  name: string;
  /** Hash field or sorted-set member. */
  field?: string;
}

/** Reads a data record's storage key; undefined for TTL index and unknown keys. */
export function parseStorageKey(rawKey: string): ParsedStorageKey | undefined {
  const colon = rawKey.indexOf(":");
  if (colon < 0) return undefined;
  const kind = rawKey.slice(0, colon);
  if (!DATA_PREFIXES.includes(kind)) return undefined;
  const rest = rawKey.slice(colon + 1);
  if (!FIELD_KINDS.has(kind)) return { kind, name: rest };
  const end = rest.indexOf(":");
  if (end < 0) return undefined;
  return { kind, name: unescapeKeyName(rest.slice(0, end)), field: rest.slice(end + 1) };
}

/**
 * The storage key with its name unescaped, as people read it: the hash
 * "app:user" field "name" is stored as h:app%3Auser:name and reads as
 * h:app:user:name. Unknown keys come back unchanged.
 */
export function readableStorageKey(rawKey: string): string {
  const parsed = parseStorageKey(rawKey);
  if (!parsed || parsed.field === undefined) return rawKey;
  return `${parsed.kind}:${parsed.name}:${parsed.field}`;
}

/** Splits a logical name into the remote server that owns it ("Local" for none) and its key. */
export function splitNamespace(name: string): { server: string; key: string } {
  if (name.startsWith(`${PREFIX_CLIENT}:`)) {
    const end = name.indexOf(":", PREFIX_CLIENT.length + 1);
    if (end > PREFIX_CLIENT.length + 1) {
      return { server: decodeServerId(name.slice(PREFIX_CLIENT.length + 1, end)), key: name.slice(end + 1) };
    }
  }
  return { server: "Local", key: name };
}

/** The type name type() reports for a storage kind. */
export const KIND_TYPE_NAMES: Readonly<Record<string, string>> = {
  s: "string", h: "hash", z: "zset", l: "list", st: "set", pf: "pf", geo: "geo", x: "stream", json: "json", rl: "ratelimit"
};

export function clientDataKey(kind: Kind, serverId: string, name: string, key?: string): string {
  const prefix = kind === "string" ? PREFIX_STRING : kind === "hash" ? PREFIX_HASH : PREFIX_ZSET;
  return prefix === PREFIX_STRING
    ? storageKey(prefix, `${serverNamespacePrefix(serverId)}${name}`)
    : storageKey(prefix, `${serverNamespacePrefix(serverId)}${name}`, key);
}

export function configKey(suffix: string): string {
  return `${PREFIX_CONFIG}:${suffix}`;
}

/**
 * Encode an expiration index key.
 *
 *   ttl/<19-digit-expiresAt>/<fullDataKey>
 *
 * The full data key (e.g. `s:client:server-a:my/key`) is appended verbatim
 * after the second slash, so keys containing slashes do not break parsing:
 * parse by locating the first two slashes only.
 */
export function ttlIndexKey(expiresAt: number, fullDataKey: string): string {
  const ts = String(Math.max(0, Math.floor(expiresAt))).padStart(19, "0");
  return `${PREFIX_TTL_INDEX}/${ts}/${fullDataKey}`;
}

/** Range over every index entry whose expiresAt <= nowMs. */
export function ttlIndexRange(nowMs: number): { gte: string; lte: string } {
  const end = String(Math.floor(nowMs)).padStart(19, "0");
  return { gte: `${PREFIX_TTL_INDEX}/0000000000000000000/`, lte: `${PREFIX_TTL_INDEX}/${end}/￿` };
}

/** Parse the data prefix (`s`, `h`, `z`) out of a raw LevelDB key. */
export function parseKind(rawKey: string): Kind | "client" | "config" | "unknown" {
  if (rawKey.startsWith("s:client:")) return "client";
  if (rawKey.startsWith("h:client:")) return "client";
  if (rawKey.startsWith("z:client:")) return "client";
  if (rawKey.startsWith("s:")) return "string";
  if (rawKey.startsWith("h:")) return "hash";
  if (rawKey.startsWith("z:")) return "zset";
  if (rawKey.startsWith("config:")) return "config";
  return "unknown";
}
/**
 * Sorted-set score index
 *
 *   zs:<escaped name>:<16 hex digits of the score>:<member>
 *
 * The score digits are the IEEE-754 double with its sign bit flipped (for
 * positive numbers) or all bits inverted (for negative ones), so the bytes
 * sort exactly like the numbers. LevelDB then keeps every set ordered by
 * score and, for equal scores, by member bytes (Redis order), and range
 * queries walk only the part of the set they return.
 *
 * Index rows are derived data: they are written in the same batch as the
 * member record (`z:<name>:<member>`), never backed up, and rebuilt on
 * restore or by checkIntegrity({ repair: true }).
 */
export const PREFIX_ZSET_INDEX = "zs";

/** Derived key families: never listed as data, never backed up. */
export const DERIVED_PREFIXES: readonly string[] = [`${PREFIX_ZSET_INDEX}:`, `${PREFIX_TTL_INDEX}/`];

export function encodeScore(score: number): string {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(score === 0 ? 0 : score); // -0 sorts as 0
  if (bytes[0] & 0x80) {
    for (let i = 0; i < 8; i++) bytes[i] = ~bytes[i] & 0xff;
  } else {
    bytes[0] |= 0x80;
  }
  return bytes.toString("hex");
}

export function decodeScore(hex: string): number {
  const bytes = Buffer.from(hex, "hex");
  if (bytes[0] & 0x80) {
    bytes[0] &= 0x7f;
  } else {
    for (let i = 0; i < 8; i++) bytes[i] = ~bytes[i] & 0xff;
  }
  return bytes.readDoubleBE(0);
}

/** Every index row of the sorted set `name` starts with this. */
export function zsetIndexPrefix(name: string): string {
  return `${PREFIX_ZSET_INDEX}:${escapeKeyName(name)}:`;
}

/** Exclusive upper bound of every index row of `name` (':' + 1 is ';'). */
export function zsetIndexEnd(name: string): string {
  return `${PREFIX_ZSET_INDEX}:${escapeKeyName(name)};`;
}

export function zsetIndexKey(name: string, score: number, member: string): string {
  return `${zsetIndexPrefix(name)}${encodeScore(score)}:${member}`;
}

/** Parses an index row; `prefix` is zsetIndexPrefix(name). */
export function parseZsetIndexKey(rawKey: string, prefix: string): { score: number; member: string } | undefined {
  if (!rawKey.startsWith(prefix) || rawKey.length < prefix.length + 17 || rawKey[prefix.length + 16] !== ":") return undefined;
  return { member: rawKey.slice(prefix.length + 17), score: decodeScore(rawKey.slice(prefix.length, prefix.length + 16)) };
}

/** Parses any index row into its set name, score and member. */
export function parseAnyZsetIndexKey(rawKey: string): { name: string; score: number; member: string } | undefined {
  if (!rawKey.startsWith(`${PREFIX_ZSET_INDEX}:`)) return undefined;
  const end = rawKey.indexOf(":", PREFIX_ZSET_INDEX.length + 1);
  if (end < 0) return undefined;
  const name = unescapeKeyName(rawKey.slice(PREFIX_ZSET_INDEX.length + 1, end));
  const parsed = parseZsetIndexKey(rawKey, zsetIndexPrefix(name));
  return parsed && { name, ...parsed };
}

/** The storage prefix of every derived index row belonging to names starting with `namePrefix`. */
export function zsetIndexNamePrefix(namePrefix: string): string {
  return `${PREFIX_ZSET_INDEX}:${escapeKeyName(namePrefix)}`;
}

/** True for TTL index and sorted-set index rows. */
export function isDerivedKey(rawKey: string): boolean {
  return rawKey.startsWith("ttl/") || rawKey.startsWith(`${PREFIX_ZSET_INDEX}:`);
}
