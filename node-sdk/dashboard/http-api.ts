/**
 * The HTTP data API under /v1, for callers without an SDK.
 *
 *   POST /v1/<operation>            JSON array of arguments -> { "result": ... }
 *   GET  /v1/<operation>/<arg>/...  the operations that only read
 *   GET | PUT | DELETE /v1/kv/<key> one key, with its value as the plain body
 *   GET  /v1, /v1/openapi.json      what there is to call
 *
 * Callers sign in as an allowed server and, as on every remote transport, work
 * inside that server's namespace.
 */
import { Buffer } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SSDiskDBClient } from "../core/index.ts";
import { authenticateRemote } from "../core/auth.ts";
import { scopedClient } from "../core/namespace.ts";
import { DATA_OPERATIONS, getDataOperation } from "../core/operation-catalog.ts";
import { OPERATION_DOCS } from "../core/operation-docs.ts";
import { OperationError, callOperation, statusForError, transportTarget } from "../core/service.ts";
import { fromWire, toWire } from "../core/wire-json.ts";

const MAX_BODY_BYTES = 16 * 1024 * 1024;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The server ID and API key: Bearer or X-API-Key with X-Server-Id, or Basic (curl -u id:key). */
function credentials(req: IncomingMessage): { serverId?: string; apiKey?: string } {
  const header = req.headers.authorization ?? "";
  const serverId = req.headers["x-server-id"];
  const named = typeof serverId === "string" ? serverId : undefined;
  if (/^basic /i.test(header)) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon > 0) return { serverId: decoded.slice(0, colon), apiKey: decoded.slice(colon + 1) };
  }
  if (/^bearer /i.test(header)) return { serverId: named, apiKey: header.slice(7).trim() };
  const apiKey = req.headers["x-api-key"];
  return { serverId: named, apiKey: typeof apiKey === "string" ? apiKey : undefined };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on("end", () => size > MAX_BODY_BYTES ? reject(new HttpError(413, "The request body is larger than 16 MiB")) : resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, `${what} is not valid JSON`);
  }
}

/** Plain JSON for people: a missing value is null. Bytes keep their tagged form. */
function result(value: unknown): unknown {
  return JSON.parse(JSON.stringify(toWire(value), (_key, entry) => entry && typeof entry === "object" && entry.$ssdb === "undefined" ? null : entry));
}

/**
 * Arguments of a GET: ?args=<JSON array>, or path segments. Segments are text;
 * one becomes a number where the operation's example has a number, and query
 * parameters fill an options object where the example has one.
 */
function getArguments(example: readonly unknown[], segments: string[], query: URLSearchParams): unknown[] {
  const raw = query.get("args");
  if (raw !== null) {
    const args = fromWire(parseJson(raw, "args"));
    if (!Array.isArray(args)) throw new HttpError(400, "args must be a JSON array");
    return args;
  }
  const typed = (text: string, like: unknown) => typeof like === "number" && /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
  const args: unknown[] = segments.map((segment, index) => typed(segment, example[index]));
  const options = example.findIndex((value) => value !== null && typeof value === "object" && !Array.isArray(value));
  if (options === args.length && query.size > 0) {
    const like = example[options] as Record<string, unknown>;
    args.push(Object.fromEntries([...query].map(([name, value]) => [name, value === "true" || value === "false" ? value === "true" : typed(value, like[name] ?? (/^\d+$/.test(value) && name !== "cursor" ? 0 : ""))])));
  }
  return args;
}

async function keyResource(db: SSDiskDBClient, method: string, key: string, req: IncomingMessage, query: URLSearchParams, send: (status: number, body: unknown) => void, res: ServerResponse): Promise<void> {
  if (method === "DELETE") return send(200, { deleted: await db.del(key) === 1 });
  if (method === "PUT") {
    const ttl = query.get("ttl");
    if (ttl !== null && !/^[1-9]\d*$/.test(ttl)) throw new HttpError(400, "ttl must be a whole number of milliseconds, 1 or more");
    const body = await readBody(req);
    const type = (req.headers["content-type"] ?? "").toLowerCase();
    // curl sends form encoding unless told otherwise; treat that as text too.
    const value = type.includes("json") ? parseJson(body.toString("utf8"), "The body")
      : type.startsWith("text/") || type === "" || type.startsWith("application/x-www-form-urlencoded") ? body.toString("utf8") : body;
    await db.set(key, value, ttl === null ? undefined : { ttl: Number(ttl) });
    return send(200, { ok: true });
  }
  const type = await db.type(key);
  const read: Record<string, () => Promise<unknown>> = {
    string: () => db.get(key),
    hash: () => db.hgetall(key),
    zset: () => db.zrange(key, 0, -1, { withScores: true }),
    list: () => db.lrange(key, 0, -1),
    set: () => db.smembers(key),
    stream: () => db.xrange(key),
    json: () => db.jsonget(key)
  };
  if (type === "none") throw new HttpError(404, "There is no such key");
  if (!read[type]) throw new HttpError(400, `Use the ${type} operations to read this key`);
  const value = await read[type]();
  const ttl = await db.ttl(key);
  if (Buffer.isBuffer(value)) {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-SSDiskDB-TTL": String(ttl) });
    res.end(value);
    return;
  }
  send(200, { key, type, ttl: ttl < 0 ? null : ttl, value: result(value) });
}

function index(): unknown {
  return {
    documentation: "https://ssdiskdb.js.org/rest-api/",
    openapi: "/v1/openapi.json",
    operations: DATA_OPERATIONS.map(({ name, category, readOnly, exampleArgs }) => ({
      name, category, methods: readOnly ? ["GET", "POST"] : ["POST"], ...OPERATION_DOCS[name], example: exampleArgs
    }))
  };
}

/** An OpenAPI 3.1 description, so that generators and API clients can use /v1. */
export function openApiDocument(): unknown {
  const reply = (description: string, schema: unknown) => ({ description, content: { "application/json": { schema } } });
  const errors = {
    400: reply("The arguments are wrong", { $ref: "#/components/schemas/Error" }),
    401: reply("No API key", { $ref: "#/components/schemas/Error" }),
    403: reply("The server ID or API key is not allowed", { $ref: "#/components/schemas/Error" })
  };
  const key = { name: "key", in: "path", required: true, schema: { type: "string" } };
  return {
    openapi: "3.1.0",
    info: { title: "SSDiskDB HTTP API", version: "1", description: "Every data operation of SSDiskDB over HTTP. Arguments are a JSON array, in the order of the Node.js method." },
    servers: [{ url: "http://localhost:8971" }],
    security: [{ server: [] }],
    paths: {
      "/v1/kv/{key}": {
        get: { operationId: "readKey", tags: ["Keys"], summary: "Read a key of any type", parameters: [key], responses: { 200: reply("The key", { type: "object", properties: { key: { type: "string" }, type: { type: "string" }, ttl: { type: ["integer", "null"] }, value: {} } }), 404: reply("No such key", { $ref: "#/components/schemas/Error" }), ...errors } },
        put: { operationId: "writeKey", tags: ["Keys"], summary: "Write a string key", parameters: [key, { name: "ttl", in: "query", schema: { type: "integer", minimum: 1 }, description: "Expire after this many milliseconds" }], requestBody: { required: true, content: { "application/json": { schema: {} }, "text/plain": { schema: { type: "string" } }, "application/octet-stream": { schema: { type: "string", format: "binary" } } } }, responses: { 200: reply("Written", { type: "object", properties: { ok: { const: true } } }), ...errors } },
        delete: { operationId: "deleteKey", tags: ["Keys"], summary: "Delete a key of any type", parameters: [key], responses: { 200: reply("Whether it existed", { type: "object", properties: { deleted: { type: "boolean" } } }), ...errors } }
      },
      ...Object.fromEntries(DATA_OPERATIONS.map(({ name, category, exampleArgs }) => [`/v1/${name}`, {
        post: {
          operationId: name,
          tags: [category],
          summary: OPERATION_DOCS[name]?.summary,
          description: `Arguments: [${OPERATION_DOCS[name]?.params}]. Answers: ${OPERATION_DOCS[name]?.returns}`,
          requestBody: { required: exampleArgs.length > 0, content: { "application/json": { schema: { type: "array" }, example: exampleArgs } } },
          responses: { 200: reply("The result", { type: "object", properties: { result: {} } }), ...errors }
        }
      }]))
    },
    components: {
      securitySchemes: { server: { type: "http", scheme: "basic", description: "The server ID as the user name and its API key as the password" } },
      schemas: { Error: { type: "object", properties: { error: { type: "string" } }, required: ["error"] } }
    }
  };
}

export async function handleHttpApi(client: SSDiskDBClient, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    const method = req.method === "HEAD" ? "GET" : req.method ?? "GET";
    let segments: string[];
    try {
      segments = url.pathname.split("/").slice(2).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, "The path is not valid percent-encoding");
    }
    if (segments[segments.length - 1] === "" && segments.length < 2) segments.pop();
    if (method === "GET" && segments.length === 0) return send(200, index());
    if (method === "GET" && segments.length === 1 && segments[0] === "openapi.json") return send(200, openApiDocument());

    const { serverId, apiKey } = credentials(req);
    if (!apiKey) throw new HttpError(401, "Send your server ID and API key: Authorization: Bearer <api-key> with X-Server-Id, or Basic authentication");
    const server = authenticateRemote(client, req.socket.remoteAddress ?? "", serverId, apiKey);
    if (!server) throw new HttpError(403, "This server ID and API key are not allowed");
    const db = scopedClient(transportTarget(client), server.address);

    const [name, ...rest] = segments;
    if (name === "kv") {
      if (rest.length === 0 || rest.join("/") === "") throw new HttpError(400, "Name a key: /v1/kv/<key>");
      if (!["GET", "PUT", "DELETE"].includes(method)) throw new HttpError(405, "Use GET, PUT or DELETE");
      // A key may contain slashes, written as they are or as %2F.
      return await keyResource(db, method, rest.join("/"), req, url.searchParams, send, res);
    }
    const operation = getDataOperation(name);
    if (!operation) throw new HttpError(404, `There is no operation called ${name}. GET /v1 lists them.`);
    let args: unknown;
    if (method === "GET") {
      if (!operation.readOnly) throw new HttpError(405, `${name} changes data: send it with POST`);
      args = getArguments(operation.exampleArgs, rest, url.searchParams);
    } else if (method === "POST") {
      const body = (await readBody(req)).toString("utf8");
      args = body.trim() === "" ? [] : fromWire(parseJson(body, "The body"));
      if (!Array.isArray(args)) throw new HttpError(400, "The body must be a JSON array of arguments");
    } else {
      throw new HttpError(405, "Use GET or POST");
    }
    send(200, { result: result(await callOperation(db, name, args)) });
  } catch (error: any) {
    const status = error instanceof HttpError ? error.status : error?.name === "ReadOnlyError" ? 503 : statusForError(error);
    if (status === 500 && !(error instanceof OperationError)) console.error("[SSDiskDB] HTTP API error:", error);
    send(status, { error: error?.message ?? "The operation failed" });
  }
}
