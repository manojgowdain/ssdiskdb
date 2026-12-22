use crate::{Error, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value as Json, json};
use std::collections::BTreeMap;

/// The wire format is JSON. It has no "undefined" and no bytes, so both travel
/// as objects with this reserved key. A user's object that itself has the key
/// is wrapped, so it cannot be mistaken for a tag.
const TAG: &str = "$ssdb";
/// The server's numbers are doubles: larger integers would be stored rounded.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// A stored value: anything JSON has, or bytes.
///
/// Most Rust types convert with `into()`, which the methods of
/// [`Client`](crate::Client) do for you. For your own types use
/// [`Value::json`] and [`Value::decode`].
///
/// Bytes come back unchanged as the whole value of a string key, hash field or
/// JSON document. The server does not keep them inside lists, sets, stream
/// fields or objects; encode them yourself there, for example with base64.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Value {
    /// A stored null. A missing key is `None` instead.
    #[default]
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// A whole number, at most 2^53 - 1 in size.
    Int(i64),
    /// Any other number; not NaN or infinity.
    Float(f64),
    /// Text.
    String(String),
    /// Bytes.
    Bytes(Vec<u8>),
    /// A list of values.
    Array(Vec<Value>),
    /// Named values.
    Object(BTreeMap<String, Value>),
}

impl Value {
    /// Converts anything `serde` can serialize to JSON.
    pub fn json(value: &(impl Serialize + ?Sized)) -> Result<Self> {
        serde_json::to_value(value).map(Self::from).map_err(|e| Error::Value(format!("cannot store this value: {e}")))
    }

    /// Converts to any type `serde` can deserialize. Bytes read as a list of numbers.
    pub fn decode<T: DeserializeOwned>(self) -> Result<T> {
        serde_json::from_value(self.into()).map_err(|e| Error::Value(format!("cannot decode the value: {e}")))
    }

    /// The text, if this is a string.
    pub fn as_str(&self) -> Option<&str> {
        if let Self::String(text) = self { Some(text) } else { None }
    }

    /// The bytes, if these are bytes.
    pub fn as_bytes(&self) -> Option<&[u8]> {
        if let Self::Bytes(bytes) = self { Some(bytes) } else { None }
    }

    /// The number, if this is a whole one.
    pub fn as_i64(&self) -> Option<i64> {
        if let Self::Int(number) = self { Some(*number) } else { None }
    }

    /// The number, whole or not.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Int(number) => Some(*number as f64),
            Self::Float(number) => Some(*number),
            _ => None,
        }
    }

    pub(crate) fn to_wire(&self) -> Result<Json> {
        Ok(match self {
            Self::Null => Json::Null,
            Self::Bool(value) => json!(value),
            Self::Int(number) if number.unsigned_abs() > MAX_SAFE_INTEGER => {
                return Err(Error::Value(format!("the integer {number} would be rounded; store it as a string")));
            }
            Self::Int(number) => json!(number),
            Self::Float(number) if !number.is_finite() => {
                return Err(Error::Value(format!("{number} cannot be stored: JSON has no NaN or infinity")));
            }
            Self::Float(number) => json!(number),
            Self::String(text) => json!(text),
            Self::Bytes(bytes) => json!({ TAG: "buffer", "base64": STANDARD.encode(bytes) }),
            Self::Array(items) => Json::Array(items.iter().map(Self::to_wire).collect::<Result<_>>()?),
            Self::Object(entries) => {
                let mut object = serde_json::Map::new();
                for (key, value) in entries {
                    object.insert(key.clone(), value.to_wire()?);
                }
                if object.contains_key(TAG) { json!({ TAG: "object", "value": object }) } else { Json::Object(object) }
            }
        })
    }

    /// `None` is "undefined". Nested ones become null.
    pub(crate) fn from_wire(json: Json) -> Result<Option<Self>> {
        let mut object = match json {
            Json::Object(object) => object,
            Json::Array(items) => {
                let read = |item| Ok(Self::from_wire(item)?.unwrap_or_default());
                return Ok(Some(Self::Array(items.into_iter().map(read).collect::<Result<_>>()?)));
            }
            plain => return Ok(Some(plain.into())),
        };
        match object.get(TAG).and_then(Json::as_str) {
            Some("undefined") => return Ok(None),
            Some("buffer") => {
                if let Some(text) = object.get("base64").and_then(Json::as_str) {
                    let bytes = STANDARD.decode(text).map_err(|e| Error::Answer(format!("invalid base64: {e}")))?;
                    return Ok(Some(Self::Bytes(bytes)));
                }
            }
            Some("object") => {
                if let Some(Json::Object(inner)) = object.get_mut("value") {
                    object = std::mem::take(inner);
                }
            }
            _ => {}
        }
        let read = |(key, item)| Ok((key, Self::from_wire(item)?.unwrap_or_default()));
        Ok(Some(Self::Object(object.into_iter().map(read).collect::<Result<_>>()?)))
    }
}

/// The wire form of "no value".
pub(crate) fn undefined() -> Json {
    json!({ TAG: "undefined" })
}

fn is_undefined(json: &Json) -> bool {
    json.get(TAG).and_then(Json::as_str) == Some("undefined")
}

/// What an operation's answer converts to.
pub(crate) trait Answer: Sized {
    fn read(json: Json) -> Result<Self>;
}

fn unexpected<T>(json: &Json, wanted: &str) -> Result<T> {
    let text: String = json.to_string().chars().take(80).collect();
    Err(Error::Answer(format!("{text} instead of {wanted}")))
}

impl Answer for () {
    fn read(_: Json) -> Result<Self> {
        Ok(())
    }
}

impl Answer for bool {
    // Some writes answer 1 or 0.
    fn read(json: Json) -> Result<Self> {
        match json.as_bool().or_else(|| json.as_f64().map(|number| number != 0.0)) {
            Some(value) => Ok(value),
            None => unexpected(&json, "true or false"),
        }
    }
}

impl Answer for i64 {
    fn read(json: Json) -> Result<Self> {
        match json.as_i64().or_else(|| json.as_f64().filter(|n| n.fract() == 0.0).map(|n| n as i64)) {
            Some(number) => Ok(number),
            None => unexpected(&json, "a whole number"),
        }
    }
}

impl Answer for f64 {
    fn read(json: Json) -> Result<Self> {
        json.as_f64().map_or_else(|| unexpected(&json, "a number"), Ok)
    }
}

impl Answer for String {
    fn read(json: Json) -> Result<Self> {
        if let Json::String(text) = json { Ok(text) } else { unexpected(&json, "text") }
    }
}

impl Answer for Json {
    fn read(json: Json) -> Result<Self> {
        Ok(json)
    }
}

impl Answer for Value {
    fn read(json: Json) -> Result<Self> {
        Ok(Self::from_wire(json)?.unwrap_or_default())
    }
}

impl<T: Answer> Answer for Option<T> {
    fn read(json: Json) -> Result<Self> {
        if is_undefined(&json) { Ok(None) } else { T::read(json).map(Some) }
    }
}

impl<T: Answer> Answer for Vec<T> {
    fn read(json: Json) -> Result<Self> {
        match json {
            Json::Array(items) => items.into_iter().map(T::read).collect(),
            other => unexpected(&other, "a list"),
        }
    }
}

impl Answer for BTreeMap<String, Value> {
    fn read(json: Json) -> Result<Self> {
        match Value::from_wire(json)? {
            Some(Value::Object(object)) => Ok(object),
            _ => Ok(Self::new()),
        }
    }
}

impl From<Json> for Value {
    fn from(json: Json) -> Self {
        match json {
            Json::Null => Self::Null,
            Json::Bool(value) => Self::Bool(value),
            Json::Number(number) => match number.as_i64() {
                Some(whole) => Self::Int(whole),
                None => Self::Float(number.as_f64().unwrap_or(f64::NAN)),
            },
            Json::String(text) => Self::String(text),
            Json::Array(items) => Self::Array(items.into_iter().map(Self::from).collect()),
            Json::Object(object) => Self::Object(object.into_iter().map(|(k, v)| (k, v.into())).collect()),
        }
    }
}

impl From<Value> for Json {
    fn from(value: Value) -> Self {
        match value {
            Value::Null => Self::Null,
            Value::Bool(value) => json!(value),
            Value::Int(number) => json!(number),
            Value::Float(number) => json!(number),
            Value::String(text) => Self::String(text),
            Value::Bytes(bytes) => json!(bytes),
            Value::Array(items) => Self::Array(items.into_iter().map(Self::from).collect()),
            Value::Object(object) => Self::Object(object.into_iter().map(|(k, v)| (k, v.into())).collect()),
        }
    }
}

macro_rules! from {
    ($($type:ty => |$value:ident| $body:expr;)*) => {$(
        impl From<$type> for Value {
            fn from($value: $type) -> Self {
                $body
            }
        }
    )*};
}

from! {
    bool => |v| Self::Bool(v);
    i32 => |v| Self::Int(v.into());
    u32 => |v| Self::Int(v.into());
    i64 => |v| Self::Int(v);
    f64 => |v| Self::Float(v);
    &str => |v| Self::String(v.into());
    String => |v| Self::String(v);
    &String => |v| Self::String(v.clone());
    &[u8] => |v| Self::Bytes(v.into());
    Vec<u8> => |v| Self::Bytes(v);
    Vec<Value> => |v| Self::Array(v);
    BTreeMap<String, Value> => |v| Self::Object(v);
}

impl<const N: usize> From<&[u8; N]> for Value {
    fn from(value: &[u8; N]) -> Self {
        Self::Bytes(value.into())
    }
}

impl<T: Into<Value>> From<Option<T>> for Value {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::Null, Into::into)
    }
}
