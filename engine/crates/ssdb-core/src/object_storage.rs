//! Path-style S3 and R2 requests. Use this blocking client on a worker thread.
use crate::{backup::atomic_file, core::Result, stats::error};
use hmac::{Hmac, Mac};
use reqwest::{
    Method, Url,
    blocking::{Client, Response},
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fmt::Write,
    fs::File,
    io::{self, Read, Seek},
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
/// Validated configuration and pooled HTTP connections. Credentials are never printed.
pub struct ObjectStorage {
    client: Client,
    origin: String,
    host: String,
    bucket: String,
    prefix: String,
    region: String,
    id: String,
    secret: zeroize::Zeroizing<String>,
}
impl ObjectStorage {
    /// Read the storage object in backup-manager:settings.
    pub fn new(data: &serde_json::Value) -> Result<Self> {
        let required = |k: &str| {
            data[k]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| error(format!("Missing {k}")))
        };
        let url = Url::parse(required("endpoint")?).map_err(|_| error("Invalid endpoint"))?;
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
        let host = origin.split_once("://").unwrap().1.to_owned();
        let bucket = required("bucket")?;
        let region = required("region")?;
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
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(error)?;
        Ok(Self {
            client,
            origin,
            host,
            bucket: bucket.into(),
            prefix: if prefix.is_empty() {
                String::new()
            } else {
                format!("{prefix}/")
            },
            region: region.into(),
            id: required("accessKeyId")?.into(),
            secret: zeroize::Zeroizing::new(required("secretAccessKey")?.into()),
        })
    }
    fn sign(&self, method: &str, path: &str, query: &str, hash: &str, date: &str) -> String {
        let names = "host;x-amz-content-sha256;x-amz-date";
        let canonical = format!(
            "{method}\n{path}\n{query}\nhost:{}\nx-amz-content-sha256:{hash}\nx-amz-date:{date}\n\n{names}\n{hash}",
            self.host
        );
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
    fn send(
        &self,
        method: Method,
        name: Option<&str>,
        query: &str,
        upload: Option<&Path>,
    ) -> Result<Response> {
        let mut path = format!("/{}", self.bucket);
        if let Some(name) = name {
            if matches!(name, "" | "." | "..") || name.contains('/') {
                return Err(error("Invalid object name"));
            }
            path.push('/');
            path.push_str(&self.prefix);
            path.push_str(&encode(name));
        }
        let url = if query.is_empty() {
            format!("{}{path}", self.origin)
        } else {
            format!("{}{path}?{query}", self.origin)
        };
        let mut req = self.client.request(method.clone(), url);
        let mut digest = Sha256::new();
        if let Some(file) = upload {
            let mut input = File::open(file).map_err(error)?;
            if input.metadata().map_err(error)?.len() > 5 * 1024u64.pow(3) {
                return Err(error("Upload exceeds 5 GiB"));
            }
            io::copy(&mut input, &mut digest).map_err(error)?;
            input.rewind().map_err(error)?;
            req = req
                .header("Content-Type", "application/octet-stream")
                .body(input);
        }
        let hash = format!("{:x}", digest.finalize());
        let date = time::OffsetDateTime::now_utc()
            .format(time::macros::format_description!(
                "[year][month][day]T[hour][minute][second]Z"
            ))
            .map_err(error)?;
        let auth = self.sign(method.as_str(), &path, query, &hash, &date);
        let response = req
            .header("x-amz-date", date)
            .header("x-amz-content-sha256", hash)
            .header("Authorization", auth)
            .send()
            .map_err(error)?;
        if !response.status().is_success() {
            return Err(error(format!(
                "Object storage returned HTTP {}",
                response.status()
            )));
        }
        Ok(response)
    }
    /// Upload a file with a signed payload hash.
    pub fn upload(&self, path: &Path, name: &str) -> Result<()> {
        self.send(Method::PUT, Some(name), "", Some(path))?;
        Ok(())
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
        self.send(Method::GET, Some(name), "", None)
    }
    /// Delete one object.
    pub fn remove(&self, name: &str) -> Result<()> {
        self.send(Method::DELETE, Some(name), "", None)?;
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
            self.send(Method::GET, None, &query, None)?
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
    fn object_storage_loopback() {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let c = client(&format!("http://{}", listener.local_addr().unwrap()));
        let worker = std::thread::spawn(move || {
            let first = "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>a+b/=</NextContinuationToken></ListBucketResult>";
            let last = "<ListBucketResult><Contents><Key>file</Key><Size>3</Size><LastModified>2026-12-18T00:00:00Z</LastModified></Contents></ListBucketResult>";
            for (request, reply, length) in [
                ("PUT /demo/file", "", 0),
                ("GET /demo?delimiter=%2F&list-type=2", first, first.len()),
                (
                    "GET /demo?continuation-token=a%2Bb%2F%3D&delimiter=%2F&list-type=2",
                    last,
                    last.len(),
                ),
                ("GET /demo/file", "abc", 3),
                ("GET /demo/file", "x", 3),
                ("DELETE /demo/file", "", 0),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut input = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(input.read_line(&mut headers).unwrap() > 0);
                }
                assert!(headers.starts_with(&format!("{request} HTTP/1.1\r\n")));
                assert!(
                    headers
                        .to_lowercase()
                        .contains("authorization: aws4-hmac-sha256")
                );
                if request.starts_with("PUT") {
                    let mut body = [0; 3];
                    input.read_exact(&mut body).unwrap();
                    assert_eq!(&body, b"abc");
                }
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{reply}").unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        std::fs::write(&src, b"abc").unwrap();
        c.upload(&src, "file").unwrap();
        let objects = c.list().unwrap();
        assert_eq!(objects[0].name, "file");
        assert_eq!(objects[0].bytes, 3);
        assert_eq!(c.download("file", &dst).unwrap(), 3);
        assert!(c.download("file", &dst).is_err());
        assert_eq!(std::fs::read(dst).unwrap(), b"abc");
        c.remove("file").unwrap();
        worker.join().unwrap();
    }
    #[test]
    #[ignore = "requires a fresh local MinIO instance"]
    fn object_storage_minio() {
        let port = std::env::var("SSDB_MINIO_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let config = json!({
            "endpoint":format!("http://127.0.0.1:{port}"),
            "region":"us-east-1",
            "bucket":format!("ssdb-test-{}",std::process::id()),
            "prefix":"test/backups",
            "accessKeyId":"ssdb-test",
            "secretAccessKey":"local-fixture-only"
        });
        let c = ObjectStorage::new(&config).unwrap();
        c.send(Method::PUT, None, "", None).unwrap();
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
        assert_eq!(std::fs::read(output).unwrap(), b"backup bytes");
        c.remove(name).unwrap();
        assert!(c.list().unwrap().is_empty());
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
            manager.connect_storage(config).await.unwrap();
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
        c.send(Method::DELETE, None, "", None).unwrap();
    }
}
