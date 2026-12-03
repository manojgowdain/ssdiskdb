// Mirror of src/core/wire-json.ts: Buffers and undefined survive JSON.
const TAG = "$ssdb";

export interface WireBuffer { kind: "buffer"; base64: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Decodes the SSDiskDB wire format. Buffers become {kind:"buffer", base64}. */
export function fromWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromWire);
  if (!isPlainObject(value)) return value;
  const tag = value[TAG];
  if (tag === "undefined") return undefined;
  if (tag === "buffer" && typeof value.base64 === "string") return { kind: "buffer", base64: value.base64 } satisfies WireBuffer;
  const source = tag === "object" && isPlainObject(value.value) ? value.value : value;
  const decoded: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    Object.defineProperty(decoded, key, { value: fromWire(entry), enumerable: true, writable: true, configurable: true });
  }
  return decoded;
}

/** Text for showing any value: JSON, with `undefined` and buffers labelled. */
export function formatValue(value: unknown): string {
  if (value === undefined) return "(nil)";
  if (typeof value === "string") return value;
  return JSON.stringify(value, (_key, entry) => entry === undefined ? "(nil)" : entry, 2);
}
