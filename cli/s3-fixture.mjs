// A loopback-only stand-in for S3-compatible storage, for cli/test-backups.sh:
// path-style PUT, GET, DELETE and ListObjectsV2 (prefix and delimiter "/"),
// objects kept in memory. It does not check signatures: the engine's SigV4 is
// tested against MinIO (engine/crates/ssdb-core/tests/minio.ps1).
//   node cli/s3-fixture.mjs <bucket>    prints "port <n>", serves until killed
import { createServer } from "node:http";

const bucket = process.argv[2] || "test-bucket";
const objects = new Map(); // key -> Buffer
const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://fixture");
  const path = decodeURIComponent(url.pathname);
  const answer = (status, body = "", type = "application/xml") => {
    res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  };
  if (!path.startsWith(`/${bucket}`)) return answer(404, "<Error><Code>NoSuchBucket</Code></Error>");
  const key = path.slice(bucket.length + 2);
  if (req.method === "GET" && !key && url.searchParams.get("list-type") === "2") {
    const prefix = url.searchParams.get("prefix") || "";
    const contents = [...objects.entries()]
      .filter(([name]) => name.startsWith(prefix) && !name.slice(prefix.length).includes("/"))
      .map(([name, data]) => `<Contents><Key>${xml(name)}</Key><Size>${data.length}</Size><LastModified>2026-12-22T00:00:00.000Z</LastModified></Contents>`)
      .join("");
    return answer(200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${xml(prefix)}</Prefix><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
  }
  if (req.method === "PUT" && key) {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { objects.set(key, Buffer.concat(chunks)); answer(200); });
    return;
  }
  if ((req.method === "GET" || req.method === "HEAD") && key) {
    const data = objects.get(key);
    if (!data) return answer(404, "<Error><Code>NoSuchKey</Code></Error>");
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": data.length });
    return res.end(req.method === "HEAD" ? undefined : data);
  }
  if (req.method === "DELETE" && key) {
    objects.delete(key);
    return answer(204);
  }
  answer(400, "<Error><Code>InvalidRequest</Code></Error>");
});
server.listen(0, "127.0.0.1", () => console.log(`port ${server.address().port}`));
