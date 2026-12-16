// How apps reach this server: the listeners that are really open, the public address
// the administrator gives it (a custom domain, a proxy in front), and the HTTPS
// certificate uploaded from the dashboard. The Connect page builds every URL and code
// sample from this, so what people copy is what works.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Buffer } from "node:buffer";

/** What `ssdiskdb start` actually opened. */
export interface Listeners {
  dashboard?: { port: number; host?: string; tls: boolean };
  grpc?: { port: number; tls: boolean };
  resp?: { port: number; host: string; tls: boolean; password: boolean };
}

/**
 * The address apps use, set on the Connect page.
 * - `https: "server"`: this server serves HTTPS itself (flags or an uploaded certificate).
 * - `https: "proxy"`: a proxy in front (Cloudflare, NGINX, Caddy, a load balancer)
 *   answers HTTPS on `publicPort` and forwards to this server.
 * - `https: "none"`: plain HTTP, for a private network or this machine.
 */
export interface ConnectionSettings {
  domain?: string;
  https: "server" | "proxy" | "none";
  publicPort?: number;
  redisHost?: string;
  redisPort?: number;
  grpcHost?: string;
}

export interface CertificateSummary {
  subject: string;
  issuer: string;
  names: string[];
  validFrom: string;
  validTo: string;
  expired: boolean;
  selfSigned: boolean;
}

export interface UploadedTls {
  key: Buffer;
  cert: Buffer;
}

const META_KEY = "connection";
const TLS_FOLDER = "tls";
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV6 = /^\[?[0-9a-f:.]+\]?$/i;

/** Accepts `db.example.com`, an IP address, or a pasted URL, and answers the bare host name. */
export function normalizeHost(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`${field} must be a host name`);
  let host = value.trim().toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) {
    try { host = new URL(host).hostname; } catch { throw new Error(`${field} is not a valid address`); }
  }
  host = host.replace(/\/.*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!host) return undefined;
  if (!HOST.test(host) && !(host.includes(":") && IPV6.test(host))) {
    throw new Error(`${field} must be a domain such as db.example.com or an IP address`);
  }
  return host;
}

function port(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error(`${field} must be a port from 1 to 65535`);
  return number;
}

export function validateSettings(input: any): ConnectionSettings {
  if (!input || typeof input !== "object") throw new Error("Send the connection settings as a JSON object");
  const https = input.https ?? "none";
  if (!["server", "proxy", "none"].includes(https)) throw new Error('https must be "server", "proxy" or "none"');
  const settings: ConnectionSettings = { https };
  const domain = normalizeHost(input.domain, "Domain");
  if (domain) settings.domain = domain;
  const publicPort = port(input.publicPort, "Public port");
  if (publicPort) settings.publicPort = publicPort;
  const redisHost = normalizeHost(input.redisHost, "Redis host");
  if (redisHost) settings.redisHost = redisHost;
  const redisPort = port(input.redisPort, "Redis port");
  if (redisPort) settings.redisPort = redisPort;
  const grpcHost = normalizeHost(input.grpcHost, "gRPC host");
  if (grpcHost) settings.grpcHost = grpcHost;
  return settings;
}

export function readSettings(config: { getMeta(key: string): string | undefined } | undefined): ConnectionSettings | undefined {
  const raw = config?.getMeta(META_KEY);
  if (!raw) return undefined;
  try { return validateSettings(JSON.parse(raw)); } catch { return undefined; }
}

export function writeSettings(config: { setMeta(key: string, value: string): void }, settings: ConnectionSettings): void {
  config.setMeta(META_KEY, JSON.stringify(settings));
}

/** Checks a PEM certificate chain and private key belong together; answers the leaf certificate. */
export function checkCertificate(certPem: string, keyPem: string): crypto.X509Certificate {
  if (typeof certPem !== "string" || !certPem.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error("The certificate must be a PEM file that starts with -----BEGIN CERTIFICATE-----");
  }
  if (typeof keyPem !== "string" || !/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(keyPem)) {
    throw new Error("The private key must be a PEM file that starts with -----BEGIN PRIVATE KEY-----");
  }
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(keyPem)) {
    throw new Error("The private key is protected by a passphrase. Export it without one (openssl pkey -in key.pem -out plain.pem)");
  }
  let leaf: crypto.X509Certificate;
  try {
    leaf = new crypto.X509Certificate(certPem);
  } catch (error: any) {
    throw new Error(`The certificate cannot be read: ${error.message}`);
  }
  let key: crypto.KeyObject;
  try {
    key = crypto.createPrivateKey(keyPem);
  } catch (error: any) {
    throw new Error(`The private key cannot be read: ${error.message}`);
  }
  if (!leaf.checkPrivateKey(key)) {
    throw new Error("The private key does not belong to this certificate. Upload the key that was created with it");
  }
  return leaf;
}

export function summarize(certificate: crypto.X509Certificate, now: number = Date.now()): CertificateSummary {
  const names = (certificate.subjectAltName ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("DNS:") || entry.startsWith("IP Address:"))
    .map((entry) => entry.replace(/^DNS:|^IP Address:/, ""));
  return {
    subject: certificate.subject.replace(/\n/g, ", "),
    issuer: certificate.issuer.replace(/\n/g, ", "),
    names,
    validFrom: new Date(certificate.validFrom).toISOString(),
    validTo: new Date(certificate.validTo).toISOString(),
    expired: new Date(certificate.validTo).getTime() < now,
    selfSigned: certificate.subject === certificate.issuer
  };
}

/** True when a certificate name (exact or *.wildcard) covers the host. */
export function certificateCovers(names: string[], host: string): boolean {
  const wanted = host.toLowerCase();
  return names.some((name) => {
    const pattern = name.toLowerCase();
    if (pattern === wanted) return true;
    if (!pattern.startsWith("*.")) return false;
    const rest = pattern.slice(1);
    return wanted.endsWith(rest) && !wanted.slice(0, -rest.length).includes(".");
  });
}

const tlsFolder = (storagePath: string) => path.join(storagePath, TLS_FOLDER);

/** The certificate uploaded from the dashboard, if there is one. `ssdiskdb start` uses it when no --tls flags are given. */
export function readUploadedTls(storagePath: string | undefined): UploadedTls | undefined {
  if (!storagePath) return undefined;
  const folder = tlsFolder(storagePath);
  const certFile = path.join(folder, "cert.pem");
  const keyFile = path.join(folder, "key.pem");
  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) return undefined;
  return { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) };
}

export function saveUploadedTls(storagePath: string, certPem: string, keyPem: string): void {
  const folder = tlsFolder(storagePath);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  // Write both, then rename, so a restart never finds a new certificate with an old key.
  const certTemp = path.join(folder, `cert.pem.${process.pid}.tmp`);
  const keyTemp = path.join(folder, `key.pem.${process.pid}.tmp`);
  fs.writeFileSync(certTemp, certPem.trim() + "\n", { mode: 0o644 });
  fs.writeFileSync(keyTemp, keyPem.trim() + "\n", { mode: 0o600 });
  fs.renameSync(keyTemp, path.join(folder, "key.pem"));
  fs.renameSync(certTemp, path.join(folder, "cert.pem"));
}

export function removeUploadedTls(storagePath: string): boolean {
  const folder = tlsFolder(storagePath);
  let removed = false;
  for (const file of ["cert.pem", "key.pem"]) {
    const full = path.join(folder, file);
    if (fs.existsSync(full)) {
      fs.rmSync(full);
      removed = true;
    }
  }
  return removed;
}
