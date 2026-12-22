//! The record envelope, identical to SSDiskDB 0.5 (`legacy/node-0.x/core/codec.ts`).
//!
//! ```text
//! [flags: 1 byte][expiresAt: 8 bytes, u64 big-endian, ms since the epoch][payload]
//! flags = 0: no expiry, the payload follows at once
//! flags = 1: the 8-byte expiry follows
//! ```
//!
//! Legacy records (written before TTL support) are raw JSON and start with a JSON
//! character (`{`, `[`, `"`, `t`, `f`, `n`, `-` or a digit), never `0x00` or `0x01`, so
//! they are told apart without a marker and stay readable forever.

/// Record version of the envelope.
pub const RECORD_VERSION: u8 = 1;
/// Flag byte: no expiry.
pub const FLAG_NO_TTL: u8 = 0;
/// Flag byte: an 8-byte expiry follows.
pub const FLAG_HAS_TTL: u8 = 1;

/// Wraps `payload` in the envelope, with an expiry in ms since the epoch or none.
pub fn encode_record(payload: &[u8], expires_at: Option<u64>) -> Vec<u8> {
    match expires_at {
        None => {
            let mut buf = Vec::with_capacity(1 + payload.len());
            buf.push(FLAG_NO_TTL);
            buf.extend_from_slice(payload);
            buf
        }
        Some(at) => {
            let mut buf = Vec::with_capacity(9 + payload.len());
            buf.push(FLAG_HAS_TTL);
            buf.extend_from_slice(&at.to_be_bytes());
            buf.extend_from_slice(payload);
            buf
        }
    }
}

/// A record, unwrapped. `payload` borrows from the raw bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecodedRecord<'a> {
    /// The payload (`0x00`+JSON or `0x01`+bytes, or raw JSON for a legacy record).
    pub payload: &'a [u8],
    /// The expiry in ms since the epoch, if the record has one.
    pub expires_at: Option<u64>,
    /// [`RECORD_VERSION`], or 0 for a legacy record.
    pub version: u8,
}

/// Unwraps a raw record. Like 0.5, an empty record is an empty payload and a TTL record
/// shorter than 9 bytes is read as all payload (a truncated record does not fail the read).
pub fn decode_record(raw: &[u8]) -> DecodedRecord<'_> {
    let whole = DecodedRecord {
        payload: raw,
        expires_at: None,
        version: RECORD_VERSION,
    };
    match raw.first() {
        None => whole,
        Some(&FLAG_HAS_TTL) => match raw.get(1..9) {
            Some(at) if raw.len() >= 9 => DecodedRecord {
                payload: &raw[9..],
                expires_at: Some(u64::from_be_bytes(at.try_into().expect("8 bytes"))),
                version: RECORD_VERSION,
            },
            _ => whole,
        },
        Some(&FLAG_NO_TTL) => DecodedRecord {
            payload: &raw[1..],
            expires_at: None,
            version: RECORD_VERSION,
        },
        Some(_) => DecodedRecord {
            payload: raw,
            expires_at: None,
            version: 0,
        },
    }
}

/// True when the record is a pre-TTL legacy JSON record.
pub fn is_legacy_record(raw: &[u8]) -> bool {
    raw.first()
        .is_some_and(|&b| b != FLAG_NO_TTL && b != FLAG_HAS_TTL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        for exp in [None, Some(0), Some(1_700_000_000_000), Some(u64::MAX)] {
            let raw = encode_record(b"\x00\"hi\"", exp);
            let d = decode_record(&raw);
            assert_eq!(
                (d.payload, d.expires_at, d.version),
                (&b"\x00\"hi\""[..], exp, 1)
            );
            assert!(!is_legacy_record(&raw));
        }
    }

    #[test]
    fn legacy_and_odd_records() {
        let d = decode_record(b"{\"a\":1}");
        assert_eq!((d.version, d.expires_at), (0, None));
        assert!(is_legacy_record(b"[1]") && !is_legacy_record(b""));
        assert_eq!(decode_record(b"\x01\x00\x00").payload, b"\x01\x00\x00");
        assert_eq!(decode_record(b"").version, 1);
    }
}
