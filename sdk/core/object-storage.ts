/**
 * A small client for S3-compatible object storage: AWS S3, Cloudflare R2,
 * Backblaze B2, DigitalOcean Spaces, Wasabi, Google Cloud Storage (with HMAC
 * keys) and MinIO. It signs requests with AWS Signature Version 4 and
 * addresses buckets by path, which all of them accept, so no SDK is needed.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import { Buffer } from "node:buffer";

export interface ObjectStorageOptions {
  /** For example https://s3.eu-west-1.amazonaws.com or https://<account>.r2.cloudflarestorage.com */
  endpoint: string;
  /** The bucket's region; "auto" for Cloudflare R2. */
  region: string;
  bucket: string;
  /** Folder inside the bucket, such as "ssdiskdb/production". */
  prefix?: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface StoredObject { name: string; bytes: number; modifiedAt: string }

/** S3 and its relatives take at most 5 GiB in one upload request. */
const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
const IDLE_TIMEOUT_MS = 60_000;
const EMPTY_SHA256 = crypto.createHash("sha256").update("").digest("hex");

const hmac = (key: crypto.BinaryLike, text: string) => crypto.createHmac("sha256", key).update(text).digest();
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const unescapeXml = (text: string) => text
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const tag = (xml: string, name: string) => {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? unescapeXml(match[1]) : undefined;
};

/** Checks and normalizes connection settings; throws a TypeError that says what to fix. */
export function validateObjectStorage(options: ObjectStorageOptions): ObjectStorageOptions {
  const text = (value: unknown, label: string): string => {
    if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${label} is required`);
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new TypeError(`${label} contains a control character`);
    return value.trim();
  };
  let endpoint: URL;
  try {
    endpoint = new URL(text(options.endpoint, "Endpoint"));
  } catch {
    throw new TypeError("Endpoint must be a URL such as https://s3.eu-west-1.amazonaws.com");
  }
  if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") throw new TypeError("Endpoint must start with https:// (or http:// on a private network)");
  if (endpoint.username || endpoint.password) throw new TypeError("Put the keys in their own fields, not in the endpoint");
  if (endpoint.pathname !== "/" || endpoint.search || endpoint.hash) throw new TypeError("Endpoint must not include the bucket or a path");
  const bucket = text(options.bucket, "Bucket");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,62}$/.test(bucket)) throw new TypeError("Bucket must be 3 to 63 letters, digits, dots, dashes or underscores");
  const region = text(options.region, "Region");
  if (!/^[A-Za-z0-9-]{1,64}$/.test(region)) throw new TypeError("Region may only contain letters, digits and dashes");
  const prefix = (options.prefix ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (prefix && !/^[A-Za-z0-9._/-]{1,300}$/.test(prefix)) throw new TypeError("Folder may only contain letters, digits, '.', '_', '-' and '/'");
  if (prefix.split("/").some((part) => part === "." || part === "..")) throw new TypeError("Folder must not contain '.' or '..'");
  return {
    endpoint: endpoint.origin,
    region,
    bucket,
    prefix,
    accessKeyId: text(options.accessKeyId, "Access key ID"),
    secretAccessKey: text(options.secretAccessKey, "Secret access key")
  };
}

/** The Authorization header of one request (AWS Signature Version 4). Exported for tests. */
export function signRequest(input: {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}): string {
  const names = Object.keys(input.headers).map((name) => name.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(input.headers).map(([name, value]) => [name.toLowerCase(), value.trim()]));
  const canonical = [
    input.method,
    input.path,
    input.query,
    ...names.map((name) => `${name}:${lower[name]}`),
    "",
    names.join(";"),
    input.payloadHash
  ].join("\n");
  const timestamp = lower["x-amz-date"];
  const day = timestamp.slice(0, 8);
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", timestamp, scope, crypto.createHash("sha256").update(canonical).digest("hex")].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

async function readText(response: http.IncomingMessage, limit = 8 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) throw new Error("The storage service sent an unexpectedly large reply");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class ObjectStorage {
  private readonly options: ObjectStorageOptions;

  constructor(options: ObjectStorageOptions) {
    this.options = validateObjectStorage(options);
  }

  private key(name: string): string {
    return this.options.prefix ? `${this.options.prefix}/${name}` : name;
  }

  private async send(method: string, key: string, query: Record<string, string> = {}, body?: { file: string; bytes: number; sha256: string }): Promise<http.IncomingMessage> {
    const { endpoint, region, bucket, accessKeyId, secretAccessKey } = this.options;
    const url = new URL(endpoint);
    const requestPath = `/${[bucket, ...(key ? key.split("/") : [])].map(encode).join("/")}`;
    const queryText = Object.keys(query).sort().map((name) => `${encode(name)}=${encode(query[name])}`).join("&");
    const payloadHash = body?.sha256 ?? EMPTY_SHA256;
    const signed: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": new Date().toISOString().replace(/[-:]|\.\d{3}/g, "")
    };
    const headers: Record<string, string | number> = {
      ...signed,
      Authorization: signRequest({ method, path: requestPath, query: queryText, headers: signed, payloadHash, region, accessKeyId, secretAccessKey }),
      ...(body ? { "Content-Length": body.bytes, "Content-Type": "application/octet-stream" } : {})
    };
    const transport = url.protocol === "https:" ? https : http;
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = transport.request({
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || undefined,
        method,
        path: queryText ? `${requestPath}?${queryText}` : requestPath,
        headers
      }, resolve);
      request.setTimeout(IDLE_TIMEOUT_MS, () => request.destroy(new Error(`No answer from ${url.host} for ${IDLE_TIMEOUT_MS / 1000} seconds`)));
      request.on("error", (error: any) => reject(new Error(`Cannot reach ${url.host}: ${error?.message || error?.code || error}`)));
      if (body) pipeline(fs.createReadStream(body.file), request).catch(reject);
      else request.end();
    });
    const status = response.statusCode ?? 0;
    if (status >= 200 && status < 300) return response;
    const text = await readText(response).catch(() => "");
    const code = tag(text, "Code");
    const hints: Record<string, string> = {
      NoSuchBucket: `The bucket ${bucket} does not exist`,
      NoSuchKey: "That file is no longer in the bucket",
      InvalidAccessKeyId: "The access key ID is not valid",
      SignatureDoesNotMatch: "The secret access key is wrong",
      AccessDenied: "These keys are not allowed to do that in this bucket",
      RequestTimeTooSkewed: "This server's clock is wrong"
    };
    const detail = (code && hints[code]) || tag(text, "Message") || http.STATUS_CODES[status] || "unknown error";
    const region301 = status === 301 ? ". Check the region and endpoint" : "";
    throw new Error(`${url.host} answered ${status}: ${detail}${region301}`);
  }

  /** Every object directly in the folder. */
  async list(): Promise<StoredObject[]> {
    const prefix = this.options.prefix ? `${this.options.prefix}/` : "";
    const objects: StoredObject[] = [];
    let token: string | undefined;
    do {
      const response = await this.send("GET", "", {
        "list-type": "2",
        delimiter: "/",
        ...(prefix ? { prefix } : {}),
        ...(token ? { "continuation-token": token } : {})
      });
      const xml = await readText(response);
      for (const [, entry] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const name = (tag(entry, "Key") ?? "").slice(prefix.length);
        if (name) objects.push({ name, bytes: Number(tag(entry, "Size")), modifiedAt: tag(entry, "LastModified") ?? "" });
      }
      token = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : undefined;
    } while (token);
    return objects;
  }

  async upload(file: string, name: string): Promise<void> {
    const { size } = await fs.promises.stat(file);
    if (size > MAX_UPLOAD_BYTES) throw new Error("This backup is over 5 GB, the most one upload can hold. Download it and use your provider's own tool.");
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
    (await this.send("PUT", this.key(name), {}, { file, bytes: size, sha256: hash.digest("hex") })).resume();
  }

  /** The object's content as a stream; `content-length` is in its headers. */
  async open(name: string): Promise<http.IncomingMessage> {
    return this.send("GET", this.key(name));
  }

  /** Saves an object as `file`. A partial download never appears under that name. */
  async download(name: string, file: string): Promise<void> {
    const partial = `${file}.partial`;
    try {
      const response = await this.open(name);
      const expected = Number(response.headers["content-length"]);
      await pipeline(response, fs.createWriteStream(partial, { mode: 0o600 }));
      const { size } = await fs.promises.stat(partial);
      if (Number.isFinite(expected) && size !== expected) throw new Error("The download ended early");
      await fs.promises.rename(partial, file);
    } catch (error) {
      await fs.promises.rm(partial, { force: true });
      throw error;
    }
  }

  async remove(name: string): Promise<void> {
    (await this.send("DELETE", this.key(name))).resume();
  }
}
