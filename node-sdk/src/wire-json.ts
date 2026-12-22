/**
 * JSON wire format shared by the remote transports (HTTP RPC, gRPC Call and
 * the CLI control channel). Plain JSON loses `undefined` (it becomes `null`
 * inside arrays) and turns Buffers into `{ type, data }`; this format tags
 * both so they arrive unchanged. Tagged values use the reserved key `$ssdb`,
 * and a plain object that itself has that key is wrapped so it cannot be
 * mistaken for a tag.
 */
const TAG = "$ssdb";

// Node, Bun and Deno have Buffer, and binary values come back as Buffers there,
// as in 0.x. Browsers do not: there they come back as Uint8Arrays.
// deno-lint-ignore no-explicit-any
const NodeBuffer: any = (globalThis as any).Buffer;

function toBase64(bytes: Uint8Array): string {
  if (NodeBuffer) return NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  if (NodeBuffer) return NodeBuffer.from(text, "base64");
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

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
  if (value instanceof Uint8Array) return { [TAG]: "buffer", base64: toBase64(value) };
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
  if (tag === "buffer" && typeof value.base64 === "string") return fromBase64(value.base64);
  if (tag === "object" && isPlainObject(value.value)) return decodeEntries(value.value);
  return decodeEntries(value);
}
