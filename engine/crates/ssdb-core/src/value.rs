//! Stored values and their wire form, identical to SSDiskDB 0.5.
//!
//! **Payload** (`decodePayloadValue` / `encodePayloadValue` in `legacy/node-0.x/core/index.ts`):
//!
//! ```text
//! 0x01 + bytes      a Buffer
//! 0x00 + JSON text  any other value (JSON.stringify; undefined is stored as null)
//! raw JSON          a legacy record without the envelope byte
//! 0x02 ...          a legacy encrypted value (refused; also text starting "gcm:v1:")
//! ```
//!
//! Text that is not valid JSON reads back as a string, invalid UTF-8 as U+FFFD, and the
//! legacy text form `ssdiskdb:bytes:<base64>` as bytes.
//!
//! **Wire** (`legacy/node-0.x/core/wire-json.ts`): JSON in which `{"$ssdb":"undefined"}` is undefined,
//! `{"$ssdb":"buffer","base64":"..."}` a Buffer, and `{"$ssdb":"object","value":{...}}` a
//! plain object that itself has a `$ssdb` key.

use crate::js_json::{self, JsObject, JsValue};

/// The reserved key of wire tags.
pub const TAG: &str = "$ssdb";

/// A value as the engine holds it: a JavaScript value as 0.5 stores it, plus Buffers.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    /// `undefined` (only from the wire; stored as `null`).
    Undefined,
    /// `null`
    Null,
    /// `true` or `false`
    Bool(bool),
    /// A number.
    Number(f64),
    /// A string.
    String(String),
    /// A string containing unpaired UTF-16 code units.
    Utf16(Vec<u16>),
    /// A Buffer.
    Bytes(Vec<u8>),
    /// An array.
    Array(Vec<Value>),
    /// A plain object, entries in JavaScript order.
    Object(Vec<(String, Value)>),
}

/// A value 0.5 refuses to read: written by the removed encryption feature.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LegacyEncryptedValue;

impl std::fmt::Display for LegacyEncryptedValue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("this value was written by the removed encryption feature and cannot be read")
    }
}

impl std::error::Error for LegacyEncryptedValue {}

impl Value {
    /// A parsed JSON value, without wire tags.
    pub fn from_js(v: JsValue) -> Self {
        match v {
            JsValue::Null => Self::Null,
            JsValue::Bool(b) => Self::Bool(b),
            JsValue::Number(n) => Self::Number(n),
            JsValue::String(s) => Self::String(s),
            JsValue::Utf16(u) => Self::Utf16(u),
            JsValue::Array(a) => Self::Array(a.into_iter().map(Self::from_js).collect()),
            JsValue::Object(o) => Self::Object(
                o.entries()
                    .iter()
                    .map(|(k, v)| (k.clone(), Self::from_js(v.clone())))
                    .collect(),
            ),
        }
    }

    /// `fromWire`: decodes the `$ssdb` tags of a parsed wire value.
    pub fn from_wire(v: JsValue) -> Self {
        match v {
            JsValue::Array(a) => Self::Array(a.into_iter().map(Self::from_wire).collect()),
            JsValue::Object(o) => {
                match o.get(TAG) {
                    Some(JsValue::String(t)) if t == "undefined" => return Self::Undefined,
                    Some(JsValue::String(t)) if t == "buffer" => {
                        if let Some(JsValue::String(b64)) = o.get("base64") {
                            return Self::Bytes(base64_decode(b64));
                        }
                    }
                    Some(JsValue::String(t)) if t == "object" => {
                        if let Some(JsValue::Object(inner)) = o.get("value") {
                            return Self::decode_entries(inner);
                        }
                    }
                    _ => {}
                }
                Self::decode_entries(&o)
            }
            other => Self::from_js(other),
        }
    }

    fn decode_entries(o: &JsObject) -> Self {
        Self::Object(
            o.entries()
                .iter()
                .map(|(k, v)| (k.clone(), Self::from_wire(v.clone())))
                .collect(),
        )
    }

    /// `toWire`: the wire form, tags added.
    pub fn to_wire(&self) -> JsValue {
        match self {
            Self::Undefined => tagged(vec![(TAG.into(), JsValue::String("undefined".into()))]),
            Self::Bytes(b) => tagged(vec![
                (TAG.into(), JsValue::String("buffer".into())),
                ("base64".into(), JsValue::String(base64_encode(b))),
            ]),
            Self::Array(a) => JsValue::Array(a.iter().map(Self::to_wire).collect()),
            Self::Object(entries) => {
                let encoded = JsValue::Object(JsObject::from_entries(
                    entries
                        .iter()
                        .filter(|(_, v)| *v != Self::Undefined)
                        .map(|(k, v)| (k.clone(), v.to_wire()))
                        .collect(),
                ));
                if entries.iter().any(|(k, _)| k == TAG) {
                    tagged(vec![
                        (TAG.into(), JsValue::String("object".into())),
                        ("value".into(), encoded),
                    ])
                } else {
                    encoded
                }
            }
            Self::Null => JsValue::Null,
            Self::Bool(b) => JsValue::Bool(*b),
            Self::Number(n) => JsValue::Number(*n),
            Self::String(s) => JsValue::String(s.clone()),
            Self::Utf16(u) => JsValue::Utf16(u.clone()),
        }
    }

    /// What `JSON.stringify` sees: `None` for undefined (left out of objects, `null` in
    /// arrays), and a nested Buffer as its `toJSON()` form `{"type":"Buffer","data":[...]}`.
    pub fn to_storage_js(&self) -> Option<JsValue> {
        Some(match self {
            Self::Undefined => return None,
            Self::Null => JsValue::Null,
            Self::Bool(b) => JsValue::Bool(*b),
            Self::Number(n) => JsValue::Number(*n),
            Self::String(s) => JsValue::String(s.clone()),
            Self::Utf16(u) => JsValue::Utf16(u.clone()),
            Self::Bytes(b) => tagged(vec![
                ("type".into(), JsValue::String("Buffer".into())),
                (
                    "data".into(),
                    JsValue::Array(b.iter().map(|&x| JsValue::Number(f64::from(x))).collect()),
                ),
            ]),
            Self::Array(a) => JsValue::Array(
                a.iter()
                    .map(|v| v.to_storage_js().unwrap_or(JsValue::Null))
                    .collect(),
            ),
            Self::Object(entries) => JsValue::Object(JsObject::from_entries(
                entries
                    .iter()
                    .filter_map(|(k, v)| Some((k.clone(), v.to_storage_js()?)))
                    .collect(),
            )),
        })
    }

    /// `serialize`: the JSON text 0.5 stores (`null` for undefined).
    pub fn to_storage_json(&self) -> String {
        self.to_storage_js()
            .map_or_else(|| "null".into(), |v| js_json::stringify(&v))
    }
}

fn tagged(entries: Vec<(String, JsValue)>) -> JsValue {
    JsValue::Object(JsObject::from_entries(entries))
}

/// `encodePayloadValue`: `0x01`+bytes for a Buffer, else `0x00`+JSON.
pub fn encode_payload(value: &Value) -> Vec<u8> {
    match value {
        Value::Bytes(b) => {
            let mut out = Vec::with_capacity(1 + b.len());
            out.push(1);
            out.extend_from_slice(b);
            out
        }
        v => {
            let json = v.to_storage_json();
            let mut out = Vec::with_capacity(1 + json.len());
            out.push(0);
            out.extend_from_slice(json.as_bytes());
            out
        }
    }
}

/// `decodePayloadValue`: the value of a record payload (see the module docs).
pub fn decode_payload(payload: &[u8]) -> Result<Value, LegacyEncryptedValue> {
    match payload.first() {
        Some(1) => return Ok(Value::Bytes(payload[1..].to_vec())),
        Some(2) => return Err(LegacyEncryptedValue),
        _ => {}
    }
    let data = if payload.first() == Some(&0) {
        &payload[1..]
    } else {
        payload
    };
    let raw = String::from_utf8_lossy(data);
    if raw.starts_with("gcm:v1:") {
        return Err(LegacyEncryptedValue);
    }
    if let Some(b64) = raw.strip_prefix("ssdiskdb:bytes:") {
        return Ok(Value::Bytes(base64_decode(b64)));
    }
    Ok(match js_json::parse(&raw) {
        Ok(v) => Value::from_js(v),
        Err(_) => Value::String(raw.into_owned()),
    })
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding, as `Buffer.toString("base64")`.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Base64 as `Buffer.from(text, "base64")` reads it: both alphabets (`+/` and `-_`), other
/// characters skipped, the first `=` ends the data, and a final partial byte is dropped.
pub fn base64_decode(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for b in text.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_like_node() {
        for (text, hex) in [
            ("aGk=aGk=", "6869"),
            ("aGk", "6869"),
            ("a", ""),
            ("aG!k", "6869"),
            ("a=Gk", ""),
            ("YQ==x", "61"),
            ("a-_b", "6befdb"),
            ("a+/b", "6befdb"),
            ("aGVsbG8gd29ybGQ", "68656c6c6f20776f726c64"),
        ] {
            let got: String = base64_decode(text)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            assert_eq!(got, hex, "{text}");
        }
        for n in 0..10u8 {
            let bytes: Vec<u8> = (0..n).map(|i| i.wrapping_mul(97)).collect();
            assert_eq!(base64_decode(&base64_encode(&bytes)), bytes);
        }
        assert_eq!(base64_encode(b"hi"), "aGk=");
    }

    #[test]
    fn payloads() {
        assert_eq!(encode_payload(&Value::Undefined), b"\x00null");
        assert_eq!(encode_payload(&Value::Bytes(vec![1, 2])), b"\x01\x01\x02");
        assert_eq!(
            decode_payload(b"\x00not json"),
            Ok(Value::String("not json".into()))
        );
        assert_eq!(decode_payload(b"\x02x"), Err(LegacyEncryptedValue));
        let nested = Value::Object(vec![
            ("b".into(), Value::Bytes(b"hi".to_vec())),
            ("u".into(), Value::Undefined),
        ]);
        assert_eq!(
            nested.to_storage_json(),
            r#"{"b":{"type":"Buffer","data":[104,105]}}"#
        );
    }
}
