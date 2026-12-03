/**
 * JSON wire format shared by the remote transports (HTTP RPC, gRPC Call and
 * the CLI control channel). Plain JSON loses `undefined` (it becomes `null`
 * inside arrays) and turns Buffers into `{ type, data }`; this format tags
 * both so they arrive unchanged. Tagged values use the reserved key `$ssdb`,
 * and a plain object that itself has that key is wrapped so it cannot be
 * mistaken for a tag.
 */
const TAG = "$ssdb";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function defineEntry(target: Record<string, unknown>, key: string, value: unknown): void {
  // defineProperty, not assignment: a "__proto__" key must stay a plain key.
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Encodes a value for the wire. */
export function toWire(value: unknown): unknown {
  if (value === undefined) return { [TAG]: "undefined" };
  if (value instanceof Uint8Array) return { [TAG]: "buffer", base64: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map(toWire);
  if (isPlainObject(value)) {
    const encoded: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) defineEntry(encoded, key, toWire(entry));
    }
    return Object.prototype.hasOwnProperty.call(value, TAG) ? { [TAG]: "object", value: encoded } : encoded;
  }
  return value;
}

function decodeEntries(value: Record<string, unknown>): Record<string, unknown> {
  const decoded: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) defineEntry(decoded, key, fromWire(entry));
  return decoded;
}

/** Decodes a value produced by {@link toWire}. */
export function fromWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromWire);
  if (!isPlainObject(value)) return value;
  const tag = value[TAG];
  if (tag === "undefined") return undefined;
  if (tag === "buffer" && typeof value.base64 === "string") return Buffer.from(value.base64, "base64");
  if (tag === "object" && isPlainObject(value.value)) return decodeEntries(value.value);
  return decodeEntries(value);
}

import { Buffer } from "node:buffer";
