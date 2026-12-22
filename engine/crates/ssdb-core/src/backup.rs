//! SSDBBAK1. Snapshot reads and filesystem work run on a blocking worker.
use crate::{
    codec::decode_record,
    core::{Core, Result},
    keys,
    stats::error,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::{Compression, write::GzEncoder};
use serde_json::json;
use sha2::{Digest, Sha256};
use ssdb_storage::{Direction, KeyRange, Storage, StorageSnapshot};
use std::{
    fs::File,
    io::{self, BufWriter, Write},
    path::Path,
};

/// Metadata of a completed backup.
#[derive(Debug)]
pub struct Backup {
    /// Number of primary records.
    pub records: u64,
    /// Digest of the on-disk body.
    pub sha256: String,
    /// Final file length.
    pub bytes: u64,
}
pub(crate) fn atomic_file<T>(path: &Path, write: impl FnOnce(&mut File) -> Result<T>) -> Result<T> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent).map_err(error)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    let result = write(tmp.as_file_mut())?;
    tmp.as_file().sync_all().map_err(error)?;
    tmp.persist(path).map_err(error)?;
    #[cfg(unix)]
    File::open(parent)
        .and_then(|f| f.sync_all())
        .map_err(error)?;
    Ok(result)
}
pub(crate) fn live(
    snapshot: &impl StorageSnapshot,
    now: u64,
    mut visit: impl FnMut(&str, &[u8]) -> Result<()>,
) -> Result<u64> {
    let mut range = KeyRange::all();
    let mut count = 0;
    loop {
        let page = snapshot.scan(&range, Direction::Forward, Some(512))?;
        let Some((last, _)) = page.last() else { break };
        range.start = std::ops::Bound::Excluded(last.clone());
        for (k, v) in page {
            let Ok(key) = std::str::from_utf8(&k) else {
                continue;
            };
            if keys::is_derived_key(key)
                || keys::parse_storage_key(key).is_none()
                || decode_record(&v).expires_at.is_some_and(|t| t <= now)
            {
                continue;
            }
            visit(key, &v)?;
            count += 1;
        }
    }
    Ok(count)
}
struct Body<'a> {
    file: &'a mut File,
    hash: Sha256,
    len: u64,
}
impl Write for Body<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.file.write(buf)?;
        self.hash.update(&buf[..n]);
        self.len += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}
fn lines(
    snapshot: &impl StorageSnapshot,
    now: u64,
    output: &mut impl Write,
    compress: bool,
) -> Result<u64> {
    let encode = |sink: &mut dyn Write| {
        live(snapshot, now, |key, raw| {
            writeln!(sink, "{}", json!({"k":key,"v":STANDARD.encode(raw)})).map_err(error)
        })
    };
    let mut buf = BufWriter::new(output);
    let count = if compress {
        let mut gz = GzEncoder::new(&mut buf, Compression::default());
        let count = encode(&mut gz)?;
        gz.finish().map_err(error)?;
        count
    } else {
        encode(&mut buf)?
    };
    buf.flush().map_err(error)?;
    Ok(count)
}
impl<S: Storage> Core<S> {
    /// Atomically write the live records in one consistent snapshot.
    pub async fn backup(&self, path: &Path, compress: bool) -> Result<Backup> {
        self.backup_with_key(path, compress, None).await
    }
    /// Write a backup with optional authenticated encryption after compression.
    pub async fn backup_with_key(
        &self,
        path: &Path,
        compress: bool,
        key: Option<Secret>,
    ) -> Result<Backup> {
        let path = path.to_owned();
        let now = self.now();
        let snapshot = self.store.snapshot().await?;
        tokio::task::spawn_blocking(move||atomic_file(&path,|file|{
 let created=time::OffsetDateTime::from_unix_timestamp_nanos(now as i128*1000000).map_err(error)?.format(time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z")).map_err(error)?;
 let encryption=match &key{Some(k)=>k.header()?,None=>Json::Null};
 let header=json!({"format":"ssdiskdb-backup","formatVersion":1,"createdAt":created,"compression":if compress{"gzip"}else{"none"},"encryption":encryption}).to_string();
 file.write_all(b"SSDBBAK1").and_then(|_|file.write_all(&(header.len() as u32).to_be_bytes())).and_then(|_|file.write_all(header.as_bytes())).map_err(error)?;
 let mut body=Body{file,hash:Sha256::new(),len:0};
 let (records,tag)=if let Some(k)=key{
 let mut bytes=Zeroizing::new(Vec::new());
 let records=lines(&snapshot,now,&mut *bytes,compress)?;
 let (cipher,nonce)=k.cipher(&encryption)?;
 let tag=cipher.encrypt_in_place_detached((&nonce).into(),b"",&mut bytes).map_err(error)?;
 body.write_all(&bytes).map_err(error)?;
 (records,Some(STANDARD.encode(tag)))
 }else{(lines(&snapshot,now,&mut body,compress)?,None)};
 let sha256=format!("{:x}",body.hash.finalize());
 let trailer=json!({"records":records,"bodyBytes":body.len,"sha256":sha256,"authTag":tag}).to_string();
 file.write_all(trailer.as_bytes()).and_then(|_|file.write_all(&(trailer.len() as u32).to_be_bytes())).and_then(|_|file.write_all(b"SSDBEND1")).map_err(error)?;
 Ok(Backup{records,sha256,bytes:file.metadata().map_err(error)?.len()})
 })).await.map_err(error)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn backup_writer() {
        let dir = tempfile::tempdir().unwrap();
        let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
            .await
            .unwrap();
        db.set(
            "x",
            &crate::value::Value::Bytes(vec![0, 255]),
            &Default::default(),
        )
        .await
        .unwrap();
        for compress in [true, false] {
            let path = dir.path().join("backup.ssdbak");
            let result = db.backup(&path, compress).await.unwrap();
            assert_eq!(result.records, 1);
            let data = std::fs::read(&path).unwrap();
            assert!(data.starts_with(b"SSDBBAK1") && data.ends_with(b"SSDBEND1"));
            if let Ok(node) = std::env::var("SSDB_TEST_NODE") {
                let status=std::process::Command::new(node).args(["-e",r#"require('../../../legacy/node-0.x/dist/cjs/core/backup.js').verifyBackup(process.argv[1]).then(r=>{console.log(r);if(!r.contentVerified||r.records!==1)process.exitCode=1})"#]).arg(&path).status().unwrap();
                assert!(status.success());
            }
        }
    }
}

use aes_gcm::{AeadInPlace, Aes256Gcm, KeyInit};
use serde_json::Value as Json;
use std::io::{BufRead, BufReader};
use zeroize::Zeroizing;

/// Backup credential. Does not implement Debug or expose key material in diagnostics.
#[derive(Clone)]
pub enum Secret {
    /// UTF-8 passphrase, derived with scrypt.
    Passphrase(Zeroizing<String>),
    /// 32-byte AES key.
    Raw(Zeroizing<[u8; 32]>),
}
fn decoded<const N: usize>(v: &Json) -> Result<[u8; N]> {
    STANDARD
        .decode(v.as_str().ok_or_else(|| error("Missing base64 field"))?)
        .map_err(error)?
        .try_into()
        .map_err(|_| error("Invalid field length"))
}
impl Secret {
    fn header(&self) -> Result<Json> {
        let mut iv = [0; 12];
        getrandom::fill(&mut iv).map_err(error)?;
        let mut h = json!({"algorithm":"aes-256-gcm","iv":STANDARD.encode(iv),"kdf":"raw"});
        if matches!(self, Self::Passphrase(_)) {
            let mut salt = [0; 16];
            getrandom::fill(&mut salt).map_err(error)?;
            h["kdf"] = json!("scrypt");
            h["salt"] = json!(STANDARD.encode(salt));
            h["N"] = json!(32768);
            h["r"] = json!(8);
            h["p"] = json!(1);
        }
        Ok(h)
    }
    fn cipher(&self, h: &Json) -> Result<(Aes256Gcm, [u8; 12])> {
        if h["algorithm"] != "aes-256-gcm" {
            return Err(error("Unsupported backup encryption"));
        }
        let nonce = decoded(&h["iv"])?;
        let key = match self {
            Self::Raw(k) if h["kdf"] == "raw" => k.clone(),
            Self::Passphrase(s) if h["kdf"] == "scrypt" && !s.is_empty() => {
                let salt = decoded::<16>(&h["salt"])?;
                let param = |name: &str, default: u64| {
                    h.get(name).map_or(default, |v| v.as_u64().unwrap_or(0))
                };
                let (n, r, p) = (param("N", 32768), param("r", 8), param("p", 1));
                if !n.is_power_of_two()
                    || n > 1 << 20
                    || !(1..=32).contains(&r)
                    || !(1..=16).contains(&p)
                    || n * r > 2_097_152
                {
                    return Err(error("Backup key derivation parameters are out of range"));
                }
                let params =
                    scrypt::Params::new(n.ilog2() as u8, r as u32, p as u32, 32).map_err(error)?;
                let mut key = Zeroizing::new([0; 32]);
                scrypt::scrypt(s.as_bytes(), &salt, &params, &mut *key).map_err(error)?;
                key
            }
            _ => return Err(error("Backup key type does not match encryption header")),
        };
        Ok((Aes256Gcm::new((&*key).into()), nonce))
    }
}
pub(crate) type Records = Vec<(String, Vec<u8>)>;
pub(crate) fn read_backup(path: &Path, key: Option<&Secret>) -> Result<Records> {
    let mut bytes = Zeroizing::new(std::fs::read(path).map_err(error)?);
    let size = bytes.len();
    if size < 28 || !bytes.starts_with(b"SSDBBAK1") || !bytes.ends_with(b"SSDBEND1") {
        return Err(error("Invalid backup magic or size"));
    }
    let length = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    let start = 12 + length(8);
    let end = (size - 12)
        .checked_sub(length(size - 12))
        .filter(|end| *end >= start)
        .ok_or_else(|| error("Invalid backup lengths"))?;
    let h: Json = serde_json::from_slice(&bytes[12..start]).map_err(error)?;
    let t: Json = serde_json::from_slice(&bytes[end..size - 12]).map_err(error)?;
    let body = &mut bytes[start..end];
    if h["format"] != "ssdiskdb-backup"
        || h["formatVersion"] != 1
        || t["bodyBytes"] != body.len() as u64
        || t["sha256"] != format!("{:x}", Sha256::digest(&*body))
    {
        return Err(error("Invalid backup metadata or checksum"));
    }
    if !h["encryption"].is_null() {
        let (cipher, nonce) = key
            .ok_or_else(|| error("Backup passphrase required"))?
            .cipher(&h["encryption"])?;
        let tag = decoded::<16>(&t["authTag"])?;
        cipher
            .decrypt_in_place_detached((&nonce).into(), b"", body, (&tag).into())
            .map_err(|_| error("Wrong passphrase or modified backup"))?;
    } else if !t["authTag"].is_null() {
        return Err(error("Unexpected authentication tag"));
    }
    let reader: Box<dyn io::Read + '_> = match h["compression"].as_str() {
        Some("gzip") => Box::new(flate2::read::MultiGzDecoder::new(&body[..])),
        Some("none") => Box::new(&body[..]),
        _ => return Err(error("Unknown backup compression")),
    };
    let mut out = vec![];
    for line in BufReader::new(reader).lines() {
        let entry: Json = serde_json::from_str(&line.map_err(error)?).map_err(error)?;
        let k = entry["k"]
            .as_str()
            .filter(|s| keys::parse_storage_key(s).is_some() && !keys::is_derived_key(s))
            .ok_or_else(|| error("Unknown backup key"))?;
        let v = STANDARD
            .decode(
                entry["v"]
                    .as_str()
                    .ok_or_else(|| error("Missing backup payload"))?,
            )
            .map_err(error)?;
        out.push((k.into(), v));
    }
    if t["records"] != out.len() as u64 {
        return Err(error("Backup record count mismatch"));
    }
    Ok(out)
}
/// Read the header/trailer and verify the body digest without decrypting it.
pub fn inspect_backup(path: &Path) -> Result<Json> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = File::open(path).map_err(error)?;
    let size = file.metadata().map_err(error)?.len();
    if size < 28 {
        return Err(error("Invalid backup size"));
    }
    let mut start = [0u8; 12];
    file.read_exact(&mut start).map_err(error)?;
    if &start[..8] != b"SSDBBAK1" {
        return Err(error("Invalid backup magic"));
    }
    let header_len = u32::from_be_bytes(start[8..].try_into().unwrap()) as u64;
    file.seek(SeekFrom::End(-12)).map_err(error)?;
    let mut end = [0u8; 12];
    file.read_exact(&mut end).map_err(error)?;
    if &end[4..] != b"SSDBEND1" {
        return Err(error("Invalid backup end marker"));
    }
    let trailer_len = u32::from_be_bytes(end[..4].try_into().unwrap()) as u64;
    let body_len = size
        .checked_sub(24 + header_len + trailer_len)
        .ok_or_else(|| error("Invalid backup lengths"))?;
    if header_len > 65536 || trailer_len > 65536 {
        return Err(error("Invalid backup metadata length"));
    }
    file.seek(SeekFrom::Start(12)).map_err(error)?;
    let mut header = vec![0; header_len as usize];
    file.read_exact(&mut header).map_err(error)?;
    let h: Json = serde_json::from_slice(&header).map_err(error)?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut (&mut file).take(body_len), &mut hasher).map_err(error)?;
    let mut trailer = vec![0; trailer_len as usize];
    file.read_exact(&mut trailer).map_err(error)?;
    let t: Json = serde_json::from_slice(&trailer).map_err(error)?;
    if h["format"] != "ssdiskdb-backup"
        || h["formatVersion"] != 1
        || t["bodyBytes"] != body_len
        || t["sha256"] != format!("{:x}", hasher.finalize())
    {
        return Err(error("Invalid backup metadata or checksum"));
    }
    Ok(
        json!({"path":path,"createdAt":h["createdAt"],"records":t["records"],"bytes":size,"compressed":h["compression"]=="gzip","encrypted":!h["encryption"].is_null(),"checksumOk":true,"ok":true,"contentVerified":false}),
    )
}

/// Verify checksum, authentication tag, decompression and every record.
pub fn verify_backup(path: &Path, key: Option<&Secret>) -> Result<usize> {
    use std::io::{Read, Seek, SeekFrom};
    let report = inspect_backup(path)?;
    if report["encrypted"] == true {
        return Ok(read_backup(path, key)?.len());
    }
    let mut file = File::open(path).map_err(error)?;
    let mut length = [0; 4];
    file.seek(SeekFrom::Start(8)).map_err(error)?;
    file.read_exact(&mut length).map_err(error)?;
    let header_len = u32::from_be_bytes(length) as usize;
    if header_len > 65536 {
        return Err(error("Invalid backup metadata length"));
    }
    let mut header = vec![0; header_len];
    file.read_exact(&mut header).map_err(error)?;
    let header: Json = serde_json::from_slice(&header).map_err(error)?;
    let start = file.stream_position().map_err(error)?;
    let end = file.seek(SeekFrom::End(-12)).map_err(error)?;
    file.read_exact(&mut length).map_err(error)?;
    let trailer_len = u32::from_be_bytes(length) as usize;
    if trailer_len > 65536 {
        return Err(error("Invalid backup metadata length"));
    }
    file.seek(SeekFrom::Start(
        end.checked_sub(trailer_len as u64)
            .ok_or_else(|| error("Invalid trailer"))?,
    ))
    .map_err(error)?;
    let mut trailer = vec![0; trailer_len];
    file.read_exact(&mut trailer).map_err(error)?;
    let trailer: Json = serde_json::from_slice(&trailer).map_err(error)?;
    if !trailer["authTag"].is_null() {
        return Err(error("Unexpected authentication tag"));
    }
    file.seek(SeekFrom::Start(start)).map_err(error)?;
    let body = file.take(
        trailer["bodyBytes"]
            .as_u64()
            .ok_or_else(|| error("Invalid body length"))?,
    );
    let reader: Box<dyn Read> = match header["compression"].as_str() {
        Some("gzip") => Box::new(flate2::read::MultiGzDecoder::new(body)),
        Some("none") => Box::new(body),
        _ => return Err(error("Unknown backup compression")),
    };
    let mut count = 0;
    for line in BufReader::new(reader).lines() {
        let entry: Json = serde_json::from_str(&line.map_err(error)?).map_err(error)?;
        entry["k"]
            .as_str()
            .filter(|k| keys::parse_storage_key(k).is_some() && !keys::is_derived_key(k))
            .ok_or_else(|| error("Unknown backup key"))?;
        STANDARD
            .decode(
                entry["v"]
                    .as_str()
                    .ok_or_else(|| error("Missing backup payload"))?,
            )
            .map_err(error)?;
        count += 1;
    }
    if report["records"] != count {
        return Err(error("Backup record count mismatch"));
    }
    Ok(count)
}

#[tokio::test]
async fn backup_encryption() {
    let key = Secret::Passphrase(Zeroizing::new("ssdiskdb-corpus-passphrase-v1".into()));
    let corpus = Path::new("../../../conformance/corpus/backups");
    let plain = read_backup(&corpus.join("v0.5-full.plain.ssdbak"), None).unwrap();
    assert_eq!(
        read_backup(&corpus.join("v0.5-full.encrypted.ssdbak"), Some(&key)).unwrap(),
        plain
    );
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("encrypted.ssdbak");
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    db.incr("k", 1.).await.unwrap();
    db.backup_with_key(&path, true, Some(key)).await.unwrap();
    if let Ok(node) = std::env::var("SSDB_TEST_NODE") {
        assert!(std::process::Command::new(node).args(["-e",r#"require('../../../legacy/node-0.x/dist/cjs/core/backup.js').verifyBackup(process.argv[1],{passphrase:'ssdiskdb-corpus-passphrase-v1'}).then(r=>{console.log(r);if(!r.contentVerified||r.records!==1)process.exitCode=1})"#]).arg(&path).status().unwrap().success());
    }
    let raw = Secret::Raw(Zeroizing::new([5; 32]));
    db.backup_with_key(&path, false, Some(raw.clone()))
        .await
        .unwrap();
    assert_eq!(verify_backup(&path, Some(&raw)).unwrap(), 1);
    assert!(verify_backup(&path, Some(&Secret::Raw(Zeroizing::new([6; 32])))).is_err());
}
