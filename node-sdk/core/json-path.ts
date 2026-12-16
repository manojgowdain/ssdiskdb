/**
 * Dotted JSON paths for jsonset/jsonget/jsondel: `$`, `$.a.b`, `a.b`, `$.items.0`.
 *
 * Paths come from remote callers, so a segment may never name the prototype
 * chain, and reads and writes only follow a document's own properties.
 */
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/** Splits a path into segments; `[]` is the whole document. */
export function parseJsonPath(path: unknown): string[] {
  if (path === undefined || path === null || path === "" || path === "$") return [];
  if (typeof path !== "string") throw new TypeError("JSON path must be a string");
  const body = path.startsWith("$.") ? path.slice(2) : path.startsWith("$") ? path.slice(1) : path;
  const segments = body.split(".");
  for (const segment of segments) {
    if (segment === "" || FORBIDDEN_SEGMENTS.has(segment)) {
      throw new TypeError(`Invalid JSON path segment: ${JSON.stringify(segment)}`);
    }
  }
  return segments;
}

const hasOwn = (target: object, key: string): boolean => Object.prototype.hasOwnProperty.call(target, key);

function isContainer(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The value at `segments`, or undefined if any step is missing or inherited. */
export function jsonPathGet(document: unknown, segments: string[]): unknown {
  let cursor: unknown = document;
  for (const segment of segments) {
    if (!isContainer(cursor) || !hasOwn(cursor, segment)) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

/**
 * Sets `value` at `segments` inside `document` (mutated in place) and returns
 * it. Missing steps become plain objects; a step that exists but is not an
 * object or array is an error, as is a document that is not one.
 */
export function jsonPathSet(document: unknown, segments: string[], value: unknown): unknown {
  if (segments.length === 0) return value;
  if (!isContainer(document)) throw new TypeError("ERR the JSON document is not an object or array");
  let cursor: Record<string, unknown> = document;
  for (const segment of segments.slice(0, -1)) {
    if (!hasOwn(cursor, segment) || cursor[segment] === undefined) {
      cursor[segment] = {};
    } else if (!isContainer(cursor[segment])) {
      throw new TypeError(`ERR JSON path segment ${JSON.stringify(segment)} is not an object or array`);
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[segments[segments.length - 1]] = value;
  return document;
}

/** Removes the value at `segments` (not the whole document); true if one was removed. */
export function jsonPathDelete(document: unknown, segments: string[]): boolean {
  const parent = jsonPathGet(document, segments.slice(0, -1));
  const last = segments[segments.length - 1];
  if (!isContainer(parent) || !hasOwn(parent, last) || parent[last] === undefined) return false;
  if (Array.isArray(parent) && /^\d+$/.test(last)) parent.splice(Number(last), 1);
  else delete parent[last];
  return true;
}
