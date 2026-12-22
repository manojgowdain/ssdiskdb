//! S3-compatible object storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO,
//! SeaweedFS and others) with Signature Version 4. Use this blocking client on
//! a worker thread.
//!
//! Settings (the `storage` object in backup-manager:settings):
//! - `region` (required) and `bucket` (required);
//! - `endpoint`: the service's HTTP(S) origin. Optional for AWS S3, where it
//!   defaults to `https://s3.<region>.amazonaws.com`;
//! - `addressing`: `"virtual"` (`https://<bucket>.<host>/<key>`, what AWS
//!   recommends) or `"path"` (`https://<host>/<bucket>/<key>`). By default
//!   virtual for amazonaws.com endpoints (path-style for bucket names with dots,
//!   whose virtual host names TLS certificates do not cover), path elsewhere;
//! - `prefix`: a folder inside the bucket;
//! - `accessKeyId`, `secretAccessKey` and, for temporary credentials (AWS STS,
//!   SSO, IAM roles), `sessionToken`.
//!
//! Files larger than the multipart threshold are uploaded in parts, so a backup
//! can exceed the 5 GiB limit of a single upload; a failed multipart upload is
//! aborted so no parts are left behind.
use crate::{backup::atomic_file, core::Result, stats::error};
use hmac::{Hmac, Mac};
use reqwest::{
    Method, Url,
    blocking::{Body, Client, Response},
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fmt::Write,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
    time::Duration,
};

/// One object directly under the configured prefix.
#[derive(Debug)]
pub struct Object {
    /// Relative object name.
    pub name: String,
    /// Object length.
    pub bytes: u64,
    /// Timestamp supplied by the server.
    pub modified_at: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Page {
    #[serde(default)]
    contents: Vec<Entry>,
    #[serde(default)]
    is_truncated: bool,
    next_continuation_token: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Entry {
    key: String,
    size: u64,
    last_modified: String,
}
fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char)
        } else {
            write!(&mut out, "%{b:02X}").unwrap();
        }
    }
    out
}
fn mac(key: &[u8], data: &str) -> [u8; 32] {
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
    m.update(data.as_bytes());
    m.finalize().into_bytes().into()
}
/// The text of the first `<name>…</name>` element in an S3 XML reply.
fn xml_tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&format!("</{name}>"))? + start;
    Some(&xml[start..end])
}
/// Largest single upload S3 accepts.
const MAX_SINGLE_UPLOAD: u64 = 5 * 1024 * 1024 * 1024;
/// S3 allows at most 10 000 parts; stay below it.
const MAX_PARTS: u64 = 9_000;

/// What a request sends.
enum Payload<'a> {
    Empty,
    File(&'a Path),
    Part {
        path: &'a Path,
        offset: u64,
        len: u64,
    },
    Bytes(Vec<u8>),
}

/// Validated configuration and pooled HTTP connections. Credentials are never printed.
pub struct ObjectStorage {
    client: Client,
    scheme: String,
    /// host[:port] that requests go to (with the bucket in front for virtual addressing).
    host: String,
    virtual_host: bool,
    bucket: String,
    prefix: String,
    region: String,
    id: String,
    secret: zeroize::Zeroizing<String>,
    token: Option<zeroize::Zeroizing<String>>,
    /// Files larger than this are uploaded in parts of at least `part_size` bytes.
    multipart_threshold: u64,
    part_size: u64,
}
impl ObjectStorage {
    /// Read the storage object in backup-manager:settings.
    pub fn new(data: &serde_json::Value) -> Result<Self> {
        let text = |k: &str| data[k].as_str().map(str::trim).filter(|s| !s.is_empty());
        let required = |k: &str| text(k).ok_or_else(|| error(format!("Missing {k}")));
        let bucket = required("bucket")?;
        let region = required("region")?;
        let endpoint = match text("endpoint") {
            Some(endpoint) => endpoint.trim_end_matches('/').to_owned(),
            None if region == "auto" => {
                return Err(error(
                    "Missing endpoint (only AWS S3 can be found from the region alone)",
                ));
            }
            None => format!("https://s3.{region}.amazonaws.com"),
        };
        let url = Url::parse(&endpoint).map_err(|_| error("Invalid endpoint"))?;
        if !matches!(url.scheme(), "http" | "https")
            || url.path() != "/"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(error("Expected an HTTP(S) origin without credentials"));
        }
        let origin = url.origin().ascii_serialization();
        let (scheme, endpoint_host) = origin.split_once("://").unwrap();
        let prefix = data["prefix"]
            .as_str()
            .unwrap_or("")
            .trim()
            .trim_matches('/');
        let valid = |b: u8| b.is_ascii_alphanumeric() || b"._-".contains(&b);
        if !(3..=63).contains(&bucket.len())
            || !bucket.as_bytes()[0].is_ascii_alphanumeric()
            || !bucket.bytes().all(valid)
            || region.len() > 64
            || !region
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || prefix.len() > 300
            || !prefix.bytes().all(|b| valid(b) || b == b'/')
            || prefix.split('/').any(|s| matches!(s, "." | ".."))
        {
            return Err(error("Invalid bucket, region or prefix"));
        }
        let aws = url
            .host_str()
            .is_some_and(|h| h == "amazonaws.com" || h.ends_with(".amazonaws.com"));
        let virtual_host = match text("addressing") {
            None | Some("auto") => aws && !bucket.contains('.'),
            Some("virtual") => {
                if !bucket
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
                {
                    return Err(error(
                        "Virtual-hosted addressing needs a bucket name of lowercase letters, digits, dots and hyphens",
                    ));
                }
                true
            }
            Some("path") => false,
            Some(_) => {
                return Err(error(
                    "addressing must be \"virtual\", \"path\" or \"auto\"",
                ));
            }
        };
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(error)?;
        Ok(Self {
            client,
            scheme: scheme.into(),
            host: if virtual_host {
                format!("{bucket}.{endpoint_host}")
            } else {
                endpoint_host.into()
            },
            virtual_host,
            bucket: bucket.into(),
            prefix: if prefix.is_empty() {
                String::new()
            } else {
                format!("{prefix}/")
            },
            region: region.into(),
            id: required("accessKeyId")?.into(),
            secret: zeroize::Zeroizing::new(required("secretAccessKey")?.into()),
            token: text("sessionToken").map(|t| zeroize::Zeroizing::new(t.to_owned())),
            multipart_threshold: 64 << 20,
            part_size: 16 << 20,
        })
    }
    /// Change when uploads switch to parts, and the smallest part (tests use
    /// small values; S3 needs parts of at least 5 MiB except the last).
    #[doc(hidden)]
    pub fn with_multipart(mut self, threshold: u64, part_size: u64) -> Self {
        self.multipart_threshold = threshold;
        self.part_size = part_size;
        self
    }
    fn sign(&self, method: &str, path: &str, query: &str, hash: &str, date: &str) -> String {
        let token = self.token.as_ref().map(|t| t.as_str());
        let names = if token.is_some() {
            "host;x-amz-content-sha256;x-amz-date;x-amz-security-token"
        } else {
            "host;x-amz-content-sha256;x-amz-date"
        };
        let mut headers = format!(
            "host:{}\nx-amz-content-sha256:{hash}\nx-amz-date:{date}\n",
            self.host
        );
        if let Some(token) = token {
            let _ = writeln!(headers, "x-amz-security-token:{token}");
        }
        let canonical = format!("{method}\n{path}\n{query}\n{headers}\n{names}\n{hash}");
        let day = &date[..8];
        let scope = format!("{day}/{}/s3/aws4_request", self.region);
        let to_sign = format!(
            "AWS4-HMAC-SHA256\n{date}\n{scope}\n{:x}",
            Sha256::digest(canonical)
        );
        let mut key = mac(format!("AWS4{}", self.secret.as_str()).as_bytes(), day);
        for part in [self.region.as_str(), "s3", "aws4_request"] {
            key = mac(&key, part);
        }
        let sig = mac(&key, &to_sign)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={names}, Signature={sig}",
            self.id
        )
    }
    /// The request path of the bucket (`name` None) or of one object.
    fn path(&self, name: Option<&str>) -> Result<String> {
        let mut path = if self.virtual_host {
            String::from("/")
        } else {
            format!("/{}", self.bucket)
        };
        if let Some(name) = name {
            if matches!(name, "" | "." | "..") || name.contains('/') {
                return Err(error("Invalid object name"));
            }
            if !self.virtual_host {
                path.push('/');
            }
            path.push_str(&self.prefix);
            path.push_str(&encode(name));
        }
        Ok(path)
    }
    fn send(
        &self,
        method: Method,
        name: Option<&str>,
        query: &str,
        payload: Payload<'_>,
    ) -> Result<Response> {
        let path = self.path(name)?;
        let url = if query.is_empty() {
            format!("{}://{}{path}", self.scheme, self.host)
        } else {
            format!("{}://{}{path}?{query}", self.scheme, self.host)
        };
        let mut req = self.client.request(method.clone(), url);
        let mut digest = Sha256::new();
        match payload {
            Payload::Empty => {}
            Payload::File(file) => {
                let mut input = File::open(file).map_err(error)?;
                io::copy(&mut input, &mut digest).map_err(error)?;
                input.rewind().map_err(error)?;
                req = req
                    .header("Content-Type", "application/octet-stream")
                    .body(input);
            }
            Payload::Part { path, offset, len } => {
                let mut input = File::open(path).map_err(error)?;
                input.seek(SeekFrom::Start(offset)).map_err(error)?;
                if io::copy(&mut (&mut input).take(len), &mut digest).map_err(error)? != len {
                    return Err(error("The file changed during the upload"));
                }
                input.seek(SeekFrom::Start(offset)).map_err(error)?;
                req = req.body(Body::sized(input.take(len), len));
            }
            Payload::Bytes(bytes) => {
                digest.update(&bytes);
                req = req.header("Content-Type", "application/xml").body(bytes);
            }
        }
        let hash = format!("{:x}", digest.finalize());
        let date = time::OffsetDateTime::now_utc()
            .format(time::macros::format_description!(
                "[year][month][day]T[hour][minute][second]Z"
            ))
            .map_err(error)?;
        let auth = self.sign(method.as_str(), &path, query, &hash, &date);
        if let Some(token) = &self.token {
            req = req.header("x-amz-security-token", token.as_str());
        }
        let response = req
            .header("x-amz-date", date)
            .header("x-amz-content-sha256", hash)
            .header("Authorization", auth)
            .send()
            .map_err(error)?;
        if !response.status().is_success() {
            return Err(self.failure(response));
        }
        Ok(response)
    }
    /// An error that says what S3 said, and which region the bucket is in when that is the problem.
    fn failure(&self, response: Response) -> crate::core::CoreError {
        let status = response.status();
        let region = response
            .headers()
            .get("x-amz-bucket-region")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut body = String::new();
        let _ = response.take(64 << 10).read_to_string(&mut body);
        let mut message = format!("Object storage returned HTTP {status}");
        if let Some(code) = xml_tag(&body, "Code") {
            let _ = write!(message, " ({code}");
            if let Some(text) = xml_tag(&body, "Message").filter(|t| !t.is_empty()) {
                let _ = write!(message, ": {text}");
            }
            message.push(')');
        }
        let region = region.or_else(|| xml_tag(&body, "Region").map(str::to_owned));
        if let Some(region) = region.filter(|r| *r != self.region) {
            let _ = write!(
                message,
                ". The bucket is in region {region}: connect with that region"
            );
        }
        error(message)
    }
    /// Upload a file with a signed payload hash; large files go in parts.
    pub fn upload(&self, path: &Path, name: &str) -> Result<()> {
        let len = std::fs::metadata(path).map_err(error)?.len();
        if len <= self.multipart_threshold.min(MAX_SINGLE_UPLOAD) {
            self.send(Method::PUT, Some(name), "", Payload::File(path))?;
            return Ok(());
        }
        let part_size = self.part_size.max(len.div_ceil(MAX_PARTS));
        let mut reply = String::new();
        self.send(Method::POST, Some(name), "uploads=", Payload::Empty)?
            .take(1 << 20)
            .read_to_string(&mut reply)
            .map_err(error)?;
        let id = xml_tag(&reply, "UploadId")
            .filter(|id| !id.is_empty())
            .ok_or_else(|| error("Object storage did not start the multipart upload"))?
            .to_owned();
        let upload_id = encode(&id);
        let result = (|| -> Result<()> {
            let mut parts = String::from("<CompleteMultipartUpload>");
            let mut offset = 0;
            let mut number = 0u64;
            while offset < len {
                number += 1;
                let part = part_size.min(len - offset);
                let response = self.send(
                    Method::PUT,
                    Some(name),
                    &format!("partNumber={number}&uploadId={upload_id}"),
                    Payload::Part {
                        path,
                        offset,
                        len: part,
                    },
                )?;
                let etag = response
                    .headers()
                    .get("etag")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| error("Object storage returned no ETag for a part"))?;
                let _ = write!(
                    parts,
                    "<Part><PartNumber>{number}</PartNumber><ETag>{}</ETag></Part>",
                    etag.replace('&', "&amp;").replace('<', "&lt;")
                );
                offset += part;
            }
            parts.push_str("</CompleteMultipartUpload>");
            let mut done = String::new();
            self.send(
                Method::POST,
                Some(name),
                &format!("uploadId={upload_id}"),
                Payload::Bytes(parts.into_bytes()),
            )?
            .take(1 << 20)
            .read_to_string(&mut done)
            .map_err(error)?;
            // S3 can answer 200 and still report an error in the body.
            if let Some(code) = xml_tag(&done, "Code").filter(|_| done.contains("<Error>")) {
                return Err(error(format!(
                    "Object storage could not finish the upload ({code})"
                )));
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = self.send(
                Method::DELETE,
                Some(name),
                &format!("uploadId={upload_id}"),
                Payload::Empty,
            );
        }
        result
    }
    /// Download to a sibling temporary file and publish only on success.
    pub fn download(&self, name: &str, path: &Path) -> Result<u64> {
        let mut response = self.open(name)?;
        let expected = response.content_length();
        atomic_file(path, |out| {
            let n = io::copy(&mut response, out).map_err(error)?;
            if expected.is_some_and(|size| size != n) {
                return Err(error("Truncated download"));
            }
            Ok(n)
        })
    }
    /// Open a signed object response without copying it into the local backup directory.
    pub fn open(&self, name: &str) -> Result<Response> {
        self.send(Method::GET, Some(name), "", Payload::Empty)
    }
    /// Delete one object.
    pub fn remove(&self, name: &str) -> Result<()> {
        self.send(Method::DELETE, Some(name), "", Payload::Empty)?;
        Ok(())
    }
    /// Follow ListObjectsV2 continuations. Never cross the configured prefix.
    pub fn list(&self) -> Result<Vec<Object>> {
        let mut out = vec![];
        let mut query = String::new();
        let mut seen = std::collections::HashSet::new();
        loop {
            query.push_str("delimiter=%2F&list-type=2");
            if !self.prefix.is_empty() {
                query.push_str("&prefix=");
                query.push_str(&encode(&self.prefix));
            }
            let mut xml = String::new();
            self.send(Method::GET, None, &query, Payload::Empty)?
                .take(8 << 20)
                .read_to_string(&mut xml)
                .map_err(error)?;
            let page: Page = quick_xml::de::from_str(&xml).map_err(error)?;
            for item in page.contents {
                if let Some(name) = item
                    .key
                    .strip_prefix(&self.prefix)
                    .filter(|n| !n.is_empty() && !n.contains('/'))
                {
                    out.push(Object {
                        name: name.into(),
                        bytes: item.size,
                        modified_at: item.last_modified,
                    });
                }
            }
            if !page.is_truncated {
                break;
            }
            let token = page
                .next_continuation_token
                .filter(|t| !t.is_empty() && seen.insert(t.clone()))
                .ok_or_else(|| error("Invalid continuation token"))?;
            query = format!("continuation-token={}&", encode(&token));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn client(endpoint: &str) -> ObjectStorage {
        ObjectStorage::new(&json!({"endpoint":endpoint,"region":"us-east-1","bucket":"demo","accessKeyId":"example","secretAccessKey":"fixture"})).unwrap()
    }
    #[test]
    fn object_storage_sign() {
        let c = client("http://localhost:9000");
        let sig = c.sign(
            "GET",
            "/demo",
            "delimiter=%2F&list-type=2",
            &format!("{:x}", Sha256::digest([])),
            "20261218T141516Z",
        );
        assert!(sig.ends_with("09e521a5af81ea2d3f4688e217f8b92261a7bc74e7e8dfca48655b14802f859f"));
        assert_eq!(encode("a+b/ c"), "a%2Bb%2F%20c");
    }
    #[test]
    fn object_storage_aws_addressing() {
        let aws = |extra: serde_json::Value| {
            let mut settings = json!({"region":"eu-west-1","bucket":"my-backups","accessKeyId":"AKIAEXAMPLE","secretAccessKey":"fixture"});
            for (k, v) in extra.as_object().unwrap() {
                settings[k] = v.clone();
            }
            ObjectStorage::new(&settings)
        };
        // No endpoint: AWS S3 in that region, virtual-hosted.
        let c = aws(json!({})).unwrap();
        assert_eq!(c.host, "my-backups.s3.eu-west-1.amazonaws.com");
        assert_eq!(c.path(Some("a b")).unwrap(), "/a%20b");
        assert_eq!(c.path(None).unwrap(), "/");
        // A dotted bucket stays path-style: TLS certificates do not cover its virtual host.
        let dotted = aws(json!({"bucket":"backups.example.com"})).unwrap();
        assert_eq!(dotted.host, "s3.eu-west-1.amazonaws.com");
        assert_eq!(dotted.path(Some("x")).unwrap(), "/backups.example.com/x");
        // Addressing can be chosen; other services default to path-style.
        let path = aws(json!({"addressing":"path","prefix":"db/prod"})).unwrap();
        assert_eq!(path.path(Some("x")).unwrap(), "/my-backups/db/prod/x");
        let r2 = aws(json!({"endpoint":"https://acct.r2.cloudflarestorage.com","region":"auto"}))
            .unwrap();
        assert_eq!(r2.host, "acct.r2.cloudflarestorage.com");
        assert!(
            aws(json!({"region":"auto"})).is_err(),
            "R2 needs an endpoint"
        );
        assert!(aws(json!({"addressing":"sideways"})).is_err());
        assert!(aws(json!({"addressing":"virtual","bucket":"Upper_Case"})).is_err());
    }
    #[test]
    fn object_storage_session_token_is_signed() {
        let settings = json!({"region":"us-east-1","bucket":"demo","accessKeyId":"ASIAEXAMPLE","secretAccessKey":"fixture","sessionToken":"token-value"});
        let c = ObjectStorage::new(&settings).unwrap();
        let hash = format!("{:x}", Sha256::digest([]));
        let with = c.sign("GET", "/", "", &hash, "20261218T141516Z");
        assert!(
            with.contains(
                "SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token,"
            )
        );
        let mut plain = settings.clone();
        plain.as_object_mut().unwrap().remove("sessionToken");
        let without =
            ObjectStorage::new(&plain)
                .unwrap()
                .sign("GET", "/", "", &hash, "20261218T141516Z");
        assert_ne!(
            with.rsplit_once('=').unwrap().1,
            without.rsplit_once('=').unwrap().1
        );
    }
    /// A tiny HTTP server for one scripted exchange per connection.
    fn script(
        exchanges: Vec<(&'static str, String, &'static str)>,
    ) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            let mut seen = vec![];
            for (request, reply, extra) in exchanges {
                let (mut stream, _) = listener.accept().unwrap();
                let mut input = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(input.read_line(&mut headers).unwrap() > 0);
                }
                assert!(
                    headers.starts_with(&format!("{request} HTTP/1.1\r\n")),
                    "expected {request}, got {headers}"
                );
                assert!(
                    headers
                        .to_lowercase()
                        .contains("authorization: aws4-hmac-sha256")
                );
                let length = headers
                    .lines()
                    .find_map(|l| {
                        l.to_lowercase()
                            .strip_prefix("content-length: ")
                            .map(|n| n.trim().parse::<usize>().unwrap())
                    })
                    .unwrap_or(0);
                let mut body = vec![0; length];
                input.read_exact(&mut body).unwrap();
                seen.push(format!("{request} {}", String::from_utf8_lossy(&body)));
                let status = if extra.starts_with("HTTP/") {
                    extra
                } else {
                    "HTTP/1.1 200 OK"
                };
                let more = if extra.starts_with("HTTP/") || extra == "short" {
                    ""
                } else {
                    extra
                };
                // "short" announces two bytes more than it sends: a truncated download.
                let announced = reply.len() + if extra == "short" { 2 } else { 0 };
                write!(stream, "{status}\r\n{more}Content-Length: {announced}\r\nConnection: close\r\n\r\n{reply}").unwrap();
            }
            seen
        });
        (endpoint, worker)
    }
    #[test]
    fn object_storage_loopback() {
        let first = "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>a+b/=</NextContinuationToken></ListBucketResult>";
        let last = "<ListBucketResult><Contents><Key>file</Key><Size>3</Size><LastModified>2026-12-18T00:00:00Z</LastModified></Contents></ListBucketResult>";
        let (endpoint, worker) = script(vec![
            ("PUT /demo/file", String::new(), ""),
            ("GET /demo?delimiter=%2F&list-type=2", first.into(), ""),
            (
                "GET /demo?continuation-token=a%2Bb%2F%3D&delimiter=%2F&list-type=2",
                last.into(),
                "",
            ),
            ("GET /demo/file", "abc".into(), ""),
            ("GET /demo/file", "x".into(), "short"),
            ("DELETE /demo/file", String::new(), ""),
        ]);
        let c = client(&endpoint);
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        std::fs::write(&src, b"abc").unwrap();
        c.upload(&src, "file").unwrap();
        let objects = c.list().unwrap();
        assert_eq!(objects[0].name, "file");
        assert_eq!(objects[0].bytes, 3);
        assert_eq!(c.download("file", &dst).unwrap(), 3);
        assert!(
            c.download("file", &dst).is_err(),
            "a short body is a truncated download"
        );
        assert_eq!(std::fs::read(dst).unwrap(), b"abc");
        c.remove("file").unwrap();
        assert!(worker.join().unwrap()[0].ends_with("abc"));
    }
    #[test]
    fn object_storage_multipart_and_abort() {
        let started = "<InitiateMultipartUploadResult><UploadId>id+1</UploadId></InitiateMultipartUploadResult>";
        let (endpoint, worker) = script(vec![
            ("POST /demo/big?uploads=", started.into(), ""),
            (
                "PUT /demo/big?partNumber=1&uploadId=id%2B1",
                String::new(),
                "ETag: \"e1\"\r\n",
            ),
            (
                "PUT /demo/big?partNumber=2&uploadId=id%2B1",
                String::new(),
                "ETag: \"e2\"\r\n",
            ),
            (
                "PUT /demo/big?partNumber=3&uploadId=id%2B1",
                String::new(),
                "ETag: \"e3\"\r\n",
            ),
            (
                "POST /demo/big?uploadId=id%2B1",
                "<CompleteMultipartUploadResult/>".into(),
                "",
            ),
            // A second upload whose second part fails is aborted.
            ("POST /demo/big?uploads=", started.into(), ""),
            (
                "PUT /demo/big?partNumber=1&uploadId=id%2B1",
                String::new(),
                "ETag: \"e1\"\r\n",
            ),
            (
                "PUT /demo/big?partNumber=2&uploadId=id%2B1",
                "<Error><Code>SlowDown</Code><Message>Reduce your request rate.</Message></Error>"
                    .into(),
                "HTTP/1.1 503 Service Unavailable",
            ),
            ("DELETE /demo/big?uploadId=id%2B1", String::new(), ""),
        ]);
        let c = client(&endpoint).with_multipart(4, 4);
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        std::fs::write(&src, b"0123456789").unwrap();
        c.upload(&src, "big").unwrap();
        let err = c.upload(&src, "big").unwrap_err().to_string();
        assert!(
            err.contains("503") && err.contains("SlowDown: Reduce your request rate."),
            "{err}"
        );
        let seen = worker.join().unwrap();
        assert!(
            seen[1].ends_with("0123") && seen[2].ends_with("4567") && seen[3].ends_with("89"),
            "{seen:?}"
        );
        assert!(
            seen[4].contains("<Part><PartNumber>3</PartNumber><ETag>\"e3\"</ETag></Part>"),
            "{}",
            seen[4]
        );
    }
    #[test]
    fn object_storage_names_the_bucket_region() {
        let body = "<Error><Code>AuthorizationHeaderMalformed</Code><Message>The authorization header is malformed; the region 'us-east-1' is wrong; expecting 'ap-south-1'</Message><Region>ap-south-1</Region></Error>";
        let (endpoint, worker) = script(vec![(
            "GET /demo/file",
            body.into(),
            "HTTP/1.1 400 Bad Request",
        )]);
        let err = client(&endpoint).open("file").unwrap_err().to_string();
        assert!(
            err.contains("AuthorizationHeaderMalformed")
                && err.contains("The bucket is in region ap-south-1"),
            "{err}"
        );
        worker.join().unwrap();
    }
    /// Against a real S3-compatible server (MinIO, SeaweedFS, or AWS itself):
    /// SSDB_S3_ENDPOINT, SSDB_S3_ACCESS_KEY, SSDB_S3_SECRET_KEY, optional
    /// SSDB_S3_REGION (default us-east-1). Creates and removes its own bucket.
    #[test]
    #[ignore = "requires an S3-compatible server (SSDB_S3_ENDPOINT)"]
    fn object_storage_live() {
        let var = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("set {k}"));
        let config = json!({
            "endpoint": var("SSDB_S3_ENDPOINT"),
            "region": std::env::var("SSDB_S3_REGION").unwrap_or_else(|_| "us-east-1".into()),
            "bucket": format!("ssdb-test-{}", std::process::id()),
            "prefix": "test/backups",
            "accessKeyId": var("SSDB_S3_ACCESS_KEY"),
            "secretAccessKey": var("SSDB_S3_SECRET_KEY")
        });
        let c = ObjectStorage::new(&config).unwrap();
        c.send(Method::PUT, None, "", Payload::Empty).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("backup");
        std::fs::write(&file, b"backup bytes").unwrap();
        let name = "auto-1.ssdbak";
        c.upload(&file, name).unwrap();
        let rows = c.list().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, name);
        let output = dir.path().join("download");
        assert_eq!(c.download(name, &output).unwrap(), 12);
        assert_eq!(std::fs::read(&output).unwrap(), b"backup bytes");
        c.remove(name).unwrap();
        assert!(c.list().unwrap().is_empty());
        // Multipart: 12 MiB in 5 MiB parts (S3's smallest part), checked byte for byte.
        let big = dir.path().join("big");
        let bytes: Vec<u8> = (0..12 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&big, &bytes).unwrap();
        let parts = ObjectStorage::new(&config)
            .unwrap()
            .with_multipart(6 << 20, 5 << 20);
        parts.upload(&big, "big.ssdbak").unwrap();
        let back = dir.path().join("big-back");
        assert_eq!(
            parts.download("big.ssdbak", &back).unwrap(),
            bytes.len() as u64
        );
        assert!(
            std::fs::read(&back).unwrap() == bytes,
            "multipart object differs"
        );
        parts.remove("big.ssdbak").unwrap();
        // A wrong secret is refused with the server's reason.
        let mut wrong = config.clone();
        wrong["secretAccessKey"] = json!("wrong-secret");
        let err = ObjectStorage::new(&wrong)
            .unwrap()
            .list()
            .unwrap_err()
            .to_string();
        assert!(err.contains("403"), "{err}");
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            use crate::backup_manager::{Manager, Schedule};
            use crate::core::Core;
            use std::sync::Arc;
            let core = Core::open(ssdb_storage::MemStorage::new(), Default::default())
                .await
                .unwrap();
            let manager = Manager::new(
                Arc::new(core),
                rusqlite::Connection::open_in_memory().unwrap(),
                dir.path().to_owned(),
                false,
            )
            .unwrap();
            manager.connect_storage(config.clone()).await.unwrap();
            manager
                .set_schedule(Schedule {
                    enabled: true,
                    upload: true,
                    keep: 1,
                    ..Default::default()
                })
                .unwrap();
            assert!(manager.run_due().await.unwrap());
            manager.disconnect_storage().await.unwrap();
            assert!(!manager.status().unwrap().0.upload);
        });
        let scheduled = c.list().unwrap();
        assert_eq!(scheduled.len(), 1);
        assert!(scheduled[0].name.starts_with("auto-"));
        c.remove(&scheduled[0].name).unwrap();
        c.send(Method::DELETE, None, "", Payload::Empty).unwrap();
    }
}
