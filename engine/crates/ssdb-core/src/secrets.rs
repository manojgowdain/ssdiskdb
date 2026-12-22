//! Secrets kept encrypted at rest (step 13.3): the object storage secret
//! and session token in the engine configuration database.
//!
//! The key is 32 random bytes in a key file (64 hex characters), by default
//! `ssdiskdb-secrets.key` in the data folder, mode 0600. A sealed value is
//! `enc:v1:` and base64 of a 12-byte nonce and the AES-256-GCM ciphertext; the
//! field name is the associated data, so a value cannot be moved to another
//! field. A copy of the SQLite file without the key file reveals nothing.
//! Design: `docs/superpowers/specs/2026-12-23-encrypted-secrets.md`.
use crate::core::CoreError;
use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use base64::Engine;
use serde_json::Value as Json;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, CoreError>;

/// The default key file name, in the data folder.
pub const KEY_FILE: &str = "ssdiskdb-secrets.key";
const PREFIX: &str = "enc:v1:";
/// The fields of the object storage settings that are sealed.
pub const SECRET_FIELDS: [&str; 2] = ["secretAccessKey", "sessionToken"];

fn error(message: impl Into<String>) -> CoreError {
    CoreError::Type(message.into())
}

/// An AES-256-GCM key read from a key file.
pub struct SecretBox {
    cipher: Aes256Gcm,
    path: PathBuf,
}

impl std::fmt::Debug for SecretBox {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecretBox")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

impl SecretBox {
    /// Reads the key file, creating it (mode 0600) when it does not exist.
    pub fn load_or_create(path: &Path) -> Result<Self> {
        if !path.exists() {
            let mut key = Zeroizing::new([0u8; 32]);
            getrandom::fill(key.as_mut()).map_err(|_| error("Random source unavailable"))?;
            let text = Zeroizing::new(format!("{}\n", hex(key.as_ref())));
            write_private(path, text.as_bytes())?;
        }
        Self::load(path)
    }

    /// Reads an existing key file.
    pub fn load(path: &Path) -> Result<Self> {
        let text = Zeroizing::new(std::fs::read_to_string(path).map_err(|e| {
            error(format!(
                "Cannot read the secrets key file {}: {e}",
                path.display()
            ))
        })?);
        let key = Zeroizing::new(unhex(text.trim()).filter(|k| k.len() == 32).ok_or_else(
            || {
                error(format!(
                    "The secrets key file {} must hold 64 hexadecimal characters",
                    path.display()
                ))
            },
        )?);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| error("Invalid secrets key"))?;
        Ok(Self {
            cipher,
            path: path.into(),
        })
    }

    /// Where the key came from.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Whether a stored value is sealed.
    pub fn is_sealed(text: &str) -> bool {
        text.starts_with(PREFIX)
    }

    /// Encrypts one value of `field`.
    pub fn seal(&self, field: &str, plain: &str) -> Result<String> {
        let mut nonce = [0u8; 12];
        getrandom::fill(&mut nonce).map_err(|_| error("Random source unavailable"))?;
        let sealed = self
            .cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plain.as_bytes(),
                    aad: field.as_bytes(),
                },
            )
            .map_err(|_| error("Encryption failed"))?;
        let mut bytes = nonce.to_vec();
        bytes.extend(sealed);
        Ok(format!(
            "{PREFIX}{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ))
    }

    /// Decrypts one value of `field`; a plaintext value is returned as is.
    pub fn open(&self, field: &str, text: &str) -> Result<Zeroizing<String>> {
        let Some(encoded) = text.strip_prefix(PREFIX) else {
            return Ok(Zeroizing::new(text.into()));
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .ok()
            .filter(|b| b.len() > 12)
            .ok_or_else(|| error(format!("The stored {field} is damaged")))?;
        let plain = self
            .cipher
            .decrypt(Nonce::from_slice(&bytes[..12]), Payload { msg: &bytes[12..], aad: field.as_bytes() })
            .map_err(|_| {
                error(format!(
                    "Cannot decrypt the stored {field}: the secrets key file {} is not the one it was encrypted with",
                    self.path.display()
                ))
            })?;
        String::from_utf8(plain)
            .map(Zeroizing::new)
            .map_err(|_| error(format!("The stored {field} is damaged")))
    }

    /// Seals the secret fields of object storage settings that are not sealed yet.
    /// Returns whether anything changed.
    pub fn seal_fields(&self, storage: &mut Json) -> Result<bool> {
        let mut changed = false;
        for field in SECRET_FIELDS {
            if let Some(text) = storage[field]
                .as_str()
                .filter(|t| !t.is_empty() && !Self::is_sealed(t))
            {
                storage[field] = Json::String(self.seal(field, text)?);
                changed = true;
            }
        }
        Ok(changed)
    }

    /// Opens the secret fields of object storage settings.
    pub fn open_fields(&self, storage: &mut Json) -> Result<()> {
        for field in SECRET_FIELDS {
            if let Some(text) = storage[field].as_str().filter(|t| Self::is_sealed(t)) {
                storage[field] = Json::String(self.open(field, text)?.to_string());
            }
        }
        Ok(())
    }
}

/// Whether object storage settings hold sealed values.
pub fn has_sealed(storage: &Json) -> bool {
    SECRET_FIELDS
        .iter()
        .any(|f| storage[*f].as_str().is_some_and(SecretBox::is_sealed))
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let fail = |e: std::io::Error| {
        error(format!(
            "Cannot write the secrets key file {}: {e}",
            path.display()
        ))
    };
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    let mut file = options.open(path).map_err(fail)?;
    file.write_all(bytes).map_err(fail)?;
    file.sync_all().map_err(fail)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    (text.len() % 2 == 0)
        .then(|| {
            (0..text.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
                .collect()
        })
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn seal_open_and_refuse() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(KEY_FILE);
        let key = SecretBox::load_or_create(&path).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap().trim().len(), 64);
        let sealed = key.seal("secretAccessKey", "s3-secret").unwrap();
        assert!(SecretBox::is_sealed(&sealed) && !sealed.contains("s3-secret"));
        assert_ne!(
            sealed,
            key.seal("secretAccessKey", "s3-secret").unwrap(),
            "a new nonce each time"
        );
        assert_eq!(*key.open("secretAccessKey", &sealed).unwrap(), "s3-secret");
        assert_eq!(*key.open("secretAccessKey", "plain").unwrap(), "plain");
        assert!(
            key.open("sessionToken", &sealed).is_err(),
            "bound to its field"
        );
        // The same file again: same key. Another key: refused with the file named.
        assert_eq!(
            *SecretBox::load_or_create(&path)
                .unwrap()
                .open("secretAccessKey", &sealed)
                .unwrap(),
            "s3-secret"
        );
        let other = SecretBox::load_or_create(&dir.path().join("other.key")).unwrap();
        let refused = other
            .open("secretAccessKey", &sealed)
            .unwrap_err()
            .message();
        assert!(refused.contains("other.key"), "{refused}");
        std::fs::write(dir.path().join("bad.key"), "short").unwrap();
        assert!(SecretBox::load(&dir.path().join("bad.key")).is_err());

        let mut storage =
            json!({"accessKeyId":"AKIA","secretAccessKey":"s3-secret","sessionToken":""});
        assert!(key.seal_fields(&mut storage).unwrap() && has_sealed(&storage));
        assert!(!key.seal_fields(&mut storage).unwrap(), "already sealed");
        assert_eq!(storage["accessKeyId"], "AKIA");
        assert_eq!(storage["sessionToken"], "");
        key.open_fields(&mut storage).unwrap();
        assert_eq!(storage["secretAccessKey"], "s3-secret");
    }
}
