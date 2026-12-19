//! JSON exactly as JavaScript reads and writes it: `JSON.parse` and `JSON.stringify`.
//!
//! 0.5 stores values as the text `JSON.stringify` makes, and clients compare what they read
//! back, so the Rust engine must write the same bytes:
//!
//! - numbers use ECMAScript's Number-to-String (`1e21`, `1.5e-7`, `0.000001`, `-0` → `0`;
//!   `NaN` and infinities → `null`);
//! - strings escape only `"`, `\`, and control characters below U+0020 (`\b \f \n \r \t`,
//!   else `\u00XX` in lowercase hex); everything else, U+2028 and emoji included, is literal;
//! - object keys keep their order, except that keys which are array indexes (`"0"`, `"7"`,
//!   up to `"4294967294"`, no leading zeros) come first in ascending numeric order, as in
//!   every JavaScript object; a repeated key keeps its first position and its last value.
//!
//! The parser accepts exactly the JSON grammar `JSON.parse` accepts. One difference: a lone
//! UTF-16 string values with lone surrogates use a separate representation. Object keys
//! currently require valid UTF-8.
//! Values deeper than [`MAX_DEPTH`] are refused instead of overflowing the stack.

use std::fmt::{self, Write as _};

/// Deepest nesting of arrays and objects [`parse`] accepts.
pub const MAX_DEPTH: usize = 512;

/// A JSON value as JavaScript holds it.
#[derive(Debug, Clone, PartialEq)]
pub enum JsValue {
    /// `null`
    Null,
    /// `true` or `false`
    Bool(bool),
    /// A JavaScript number (a double).
    Number(f64),
    /// A valid UTF-8 string.
    String(String),
    /// A JavaScript string containing unpaired UTF-16 surrogate units.
    Utf16(Vec<u16>),
    /// An array.
    Array(Vec<JsValue>),
    /// An object, its keys in JavaScript order.
    Object(JsObject),
}

impl JsValue {
    /// Construct a JavaScript string, preserving unpaired UTF-16 units.
    pub fn from_utf16(units: Vec<u16>) -> Self {
        match String::from_utf16(&units) {
            Ok(s) => Self::String(s),
            Err(_) => Self::Utf16(units),
        }
    }
}

/// An object's entries in the order JavaScript enumerates them (see the module docs).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct JsObject {
    entries: Vec<(String, JsValue)>,
}

/// The value of `key` as an array index, if it is one: the canonical decimal form of an
/// integer from 0 to 2^32 - 2.
pub fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty()
        || b.len() > 10
        || !b.iter().all(u8::is_ascii_digit)
        || (b.len() > 1 && b[0] == b'0')
    {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    (n < u64::from(u32::MAX)).then_some(n as u32)
}

impl JsObject {
    /// An empty object.
    pub fn new() -> Self {
        Self::default()
    }

    /// Builds an object from entries in source order, as `JSON.parse` or an object literal
    /// would: index keys first, repeated keys keep their first position and last value.
    pub fn from_entries(entries: Vec<(String, JsValue)>) -> Self {
        let mut seen: std::collections::HashMap<String, usize> =
            std::collections::HashMap::with_capacity(entries.len());
        let mut unique: Vec<(String, JsValue)> = Vec::with_capacity(entries.len());
        for (k, v) in entries {
            match seen.get(&k) {
                Some(&i) => unique[i].1 = v,
                None => {
                    seen.insert(k.clone(), unique.len());
                    unique.push((k, v));
                }
            }
        }
        let (mut index, named): (Vec<_>, Vec<_>) = unique
            .into_iter()
            .partition(|(k, _)| array_index(k).is_some());
        index.sort_by_key(|(k, _)| array_index(k));
        index.extend(named);
        Self { entries: index }
    }

    /// Sets `key` (`obj[key] = value`): an existing key keeps its place, a new index key
    /// goes into numeric order, a new named key goes last.
    pub fn insert(&mut self, key: impl Into<String>, value: JsValue) {
        let key = key.into();
        if let Some(slot) = self.entries.iter_mut().find(|(k, _)| *k == key) {
            slot.1 = value;
            return;
        }
        let at = match array_index(&key) {
            Some(n) => self
                .entries
                .iter()
                .position(|(k, _)| array_index(k).is_none_or(|m| m > n))
                .unwrap_or(self.entries.len()),
            None => self.entries.len(),
        };
        self.entries.insert(at, (key, value));
    }

    /// The value of `key`.
    pub fn get(&self, key: &str) -> Option<&JsValue> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// Removes `key` (`delete obj[key]`), returning its value.
    pub fn remove(&mut self, key: &str) -> Option<JsValue> {
        let i = self.entries.iter().position(|(k, _)| k == key)?;
        Some(self.entries.remove(i).1)
    }

    /// The entries, in JavaScript order.
    pub fn entries(&self) -> &[(String, JsValue)] {
        &self.entries
    }

    /// Number of keys.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// True when the object has no key.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// ECMAScript's Number::toString(10): what `String(n)` and `JSON.stringify` print (except
/// that `JSON.stringify` writes `null` for `NaN` and the infinities).
pub fn number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n == 0.0 {
        return "0".into();
    }
    if n.is_infinite() {
        return if n > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        };
    }
    // Rust's `{:e}` gives the shortest digits that round-trip, as ECMAScript requires; only
    // the layout differs. Value = 0.d1d2...dk × 10^n.
    let sci = format!("{:e}", n.abs());
    let (mantissa, exp) = sci.split_once('e').expect("LowerExp has an exponent");
    let digits: String = mantissa.chars().filter(|&c| c != '.').collect();
    let k = digits.len() as i32;
    let n_exp = exp.parse::<i32>().expect("integer exponent") + 1;
    let mut out = String::with_capacity(k as usize + 8);
    if n < 0.0 {
        out.push('-');
    }
    if k <= n_exp && n_exp <= 21 {
        out.push_str(&digits);
        out.extend(std::iter::repeat_n('0', (n_exp - k) as usize));
    } else if 0 < n_exp && n_exp <= 21 {
        out.push_str(&digits[..n_exp as usize]);
        out.push('.');
        out.push_str(&digits[n_exp as usize..]);
    } else if -6 < n_exp && n_exp <= 0 {
        out.push_str("0.");
        out.extend(std::iter::repeat_n('0', (-n_exp) as usize));
        out.push_str(&digits);
    } else {
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        let e = n_exp - 1;
        let _ = write!(out, "e{}{}", if e < 0 { '-' } else { '+' }, e.abs());
    }
    out
}

/// Writes `s` as a JSON string literal, quotes included, as `JSON.stringify` does.
pub fn write_string(out: &mut String, s: &str) {
    out.push('"');
    let mut plain = 0;
    for (i, b) in s.bytes().enumerate() {
        let escape = match b {
            b'"' => "\\\"",
            b'\\' => "\\\\",
            b'\n' => "\\n",
            b'\r' => "\\r",
            b'\t' => "\\t",
            0x08 => "\\b",
            0x0c => "\\f",
            0..=0x1f => "",
            _ => continue,
        };
        out.push_str(&s[plain..i]);
        if escape.is_empty() {
            let _ = write!(out, "\\u{b:04x}");
        } else {
            out.push_str(escape);
        }
        plain = i + 1;
    }
    out.push_str(&s[plain..]);
    out.push('"');
}

/// Appends `JSON.stringify(value)`.
pub fn write_value(out: &mut String, value: &JsValue) {
    match value {
        JsValue::Null => out.push_str("null"),
        JsValue::Bool(true) => out.push_str("true"),
        JsValue::Bool(false) => out.push_str("false"),
        JsValue::Number(n) if n.is_finite() => out.push_str(&number_to_string(*n)),
        JsValue::Number(_) => out.push_str("null"),
        JsValue::String(s) => write_string(out, s),
        JsValue::Utf16(units) => {
            out.push('"');
            for scalar in char::decode_utf16(units.iter().copied()) {
                match scalar {
                    Ok(c) => {
                        let mut escaped = String::new();
                        write_string(&mut escaped, &c.to_string());
                        out.push_str(&escaped[1..escaped.len() - 1]);
                    }
                    Err(e) => {
                        let _ = write!(out, "\\u{:04x}", e.unpaired_surrogate());
                    }
                }
            }
            out.push('"');
        }
        JsValue::Array(items) => {
            out.push('[');
            for (i, v) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_value(out, v);
            }
            out.push(']');
        }
        JsValue::Object(obj) => {
            out.push('{');
            for (i, (k, v)) in obj.entries.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_string(out, k);
                out.push(':');
                write_value(out, v);
            }
            out.push('}');
        }
    }
}

/// `JSON.stringify(value)`.
pub fn stringify(value: &JsValue) -> String {
    let mut out = String::new();
    write_value(&mut out, value);
    out
}

impl fmt::Display for JsValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&stringify(self))
    }
}

/// Why a text is not JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    /// Byte offset of the problem.
    pub offset: usize,
    /// What was wrong.
    pub message: &'static str,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid JSON at byte {}: {}", self.offset, self.message)
    }
}

impl std::error::Error for ParseError {}

/// `JSON.parse(text)`.
pub fn parse(text: &str) -> Result<JsValue, ParseError> {
    let mut p = Parser {
        s: text.as_bytes(),
        text,
        i: 0,
    };
    p.ws();
    let v = p.value(0)?;
    p.ws();
    if p.i != p.s.len() {
        return Err(p.err("unexpected text after the value"));
    }
    Ok(v)
}

struct Parser<'a> {
    s: &'a [u8],
    text: &'a str,
    i: usize,
}

impl Parser<'_> {
    fn err(&self, message: &'static str) -> ParseError {
        ParseError {
            offset: self.i,
            message,
        }
    }

    fn ws(&mut self) {
        while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.s.get(self.i) {
            self.i += 1;
        }
    }

    fn literal(&mut self, word: &str, v: JsValue) -> Result<JsValue, ParseError> {
        if self.s[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Ok(v)
        } else {
            Err(self.err("unexpected token"))
        }
    }

    fn value(&mut self, depth: usize) -> Result<JsValue, ParseError> {
        match self.s.get(self.i) {
            None => Err(self.err("unexpected end")),
            Some(b'n') => self.literal("null", JsValue::Null),
            Some(b't') => self.literal("true", JsValue::Bool(true)),
            Some(b'f') => self.literal("false", JsValue::Bool(false)),
            Some(b'"') => Ok(JsValue::from_utf16(self.string()?)),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(b'[') => {
                if depth >= MAX_DEPTH {
                    return Err(self.err("nested too deep"));
                }
                self.i += 1;
                let mut items = Vec::new();
                self.ws();
                if self.s.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Ok(JsValue::Array(items));
                }
                loop {
                    self.ws();
                    items.push(self.value(depth + 1)?);
                    self.ws();
                    match self.s.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b']') => {
                            self.i += 1;
                            return Ok(JsValue::Array(items));
                        }
                        _ => return Err(self.err("expected ',' or ']'")),
                    }
                }
            }
            Some(b'{') => {
                if depth >= MAX_DEPTH {
                    return Err(self.err("nested too deep"));
                }
                self.i += 1;
                let mut entries = Vec::new();
                self.ws();
                if self.s.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Ok(JsValue::Object(JsObject::new()));
                }
                loop {
                    self.ws();
                    if self.s.get(self.i) != Some(&b'"') {
                        return Err(self.err("expected a string key"));
                    }
                    let k = String::from_utf16_lossy(&self.string()?);
                    self.ws();
                    if self.s.get(self.i) != Some(&b':') {
                        return Err(self.err("expected ':'"));
                    }
                    self.i += 1;
                    self.ws();
                    entries.push((k, self.value(depth + 1)?));
                    self.ws();
                    match self.s.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b'}') => {
                            self.i += 1;
                            return Ok(JsValue::Object(JsObject::from_entries(entries)));
                        }
                        _ => return Err(self.err("expected ',' or '}'")),
                    }
                }
            }
            Some(_) => Err(self.err("unexpected token")),
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.i;
        while self.s.get(self.i).is_some_and(u8::is_ascii_digit) {
            self.i += 1;
        }
        self.i - start
    }

    fn number(&mut self) -> Result<JsValue, ParseError> {
        let start = self.i;
        if self.s[self.i] == b'-' {
            self.i += 1;
        }
        match self.s.get(self.i) {
            Some(b'0') => self.i += 1,
            Some(b'1'..=b'9') => {
                self.digits();
            }
            _ => return Err(self.err("expected a digit")),
        }
        if self.s.get(self.i) == Some(&b'.') {
            self.i += 1;
            if self.digits() == 0 {
                return Err(self.err("expected a digit after '.'"));
            }
        }
        if let Some(b'e' | b'E') = self.s.get(self.i) {
            self.i += 1;
            if let Some(b'+' | b'-') = self.s.get(self.i) {
                self.i += 1;
            }
            if self.digits() == 0 {
                return Err(self.err("expected a digit in the exponent"));
            }
        }
        // Rust's parser rounds correctly, like ECMAScript; huge exponents give ±inf, tiny 0.
        let n: f64 = self.text[start..self.i]
            .parse()
            .map_err(|_| self.err("bad number"))?;
        Ok(JsValue::Number(n))
    }

    fn hex4(&mut self) -> Result<u16, ParseError> {
        let h = self
            .s
            .get(self.i..self.i + 4)
            .ok_or_else(|| self.err("short \\u escape"))?;
        if !h.iter().all(u8::is_ascii_hexdigit) {
            return Err(self.err("bad \\u escape"));
        }
        self.i += 4;
        Ok(
            u16::from_str_radix(std::str::from_utf8(h).expect("hex is ASCII"), 16)
                .expect("4 hex digits"),
        )
    }

    fn string(&mut self) -> Result<Vec<u16>, ParseError> {
        self.i += 1; // opening quote
        let mut out = Vec::new();
        let mut plain = self.i;
        loop {
            let Some(&b) = self.s.get(self.i) else {
                return Err(self.err("unterminated string"));
            };
            match b {
                b'"' => {
                    out.extend(self.text[plain..self.i].encode_utf16());
                    self.i += 1;
                    return Ok(out);
                }
                0..=0x1f => return Err(self.err("control character in string")),
                b'\\' => {
                    out.extend(self.text[plain..self.i].encode_utf16());
                    self.i += 1;
                    let Some(&e) = self.s.get(self.i) else {
                        return Err(self.err("unterminated string"));
                    };
                    self.i += 1;
                    match e {
                        b'"' => out.push('"' as u16),
                        b'\\' => out.push('\\' as u16),
                        b'/' => out.push('/' as u16),
                        b'b' => out.push('\u{8}' as u16),
                        b'f' => out.push('\u{c}' as u16),
                        b'n' => out.push('\n' as u16),
                        b'r' => out.push('\r' as u16),
                        b't' => out.push('\t' as u16),
                        b'u' => {
                            let unit = self.hex4()?;
                            out.push(unit);
                        }
                        _ => {
                            self.i -= 1;
                            return Err(self.err("bad escape"));
                        }
                    }
                    plain = self.i;
                }
                _ => self.i += 1,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round(text: &str) -> String {
        stringify(&parse(text).unwrap())
    }

    #[test]
    fn numbers_print_like_javascript() {
        let cases = [
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (123e-20, "1.23e-18"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
            (9007199254740991.0, "9007199254740991"),
        ];
        for (n, want) in cases {
            assert_eq!(number_to_string(n), want, "{n:e}");
        }
        assert_eq!(stringify(&JsValue::Number(f64::NAN)), "null");
        assert_eq!(stringify(&JsValue::Number(f64::NEG_INFINITY)), "null");
    }

    #[test]
    fn strings_escape_like_javascript() {
        assert_eq!(
            round(r#""a\"b\\c\/d\u0001\u001f\u007f\u2028😀""#),
            "\"a\\\"b\\\\c/d\\u0001\\u001f\u{7f}\u{2028}😀\""
        );
        assert_eq!(round(r#""\b\f\n\r\t""#), r#""\b\f\n\r\t""#);
        assert_eq!(round(r#""\ud83d\ude00""#), "\"😀\"");
        assert_eq!(round(r#""\ud800x""#), r#""\ud800x""#);
        assert_eq!(round(r#""\ud800\u0041""#), r#""\ud800A""#);
    }

    #[test]
    fn index_keys_come_first() {
        assert_eq!(
            round(r#"{"b":1,"10":2,"2":3,"a":4,"01":5}"#),
            r#"{"2":3,"10":2,"b":1,"a":4,"01":5}"#
        );
        assert_eq!(round(r#"{"a":1,"b":2,"a":3}"#), r#"{"a":3,"b":2}"#);
        assert_eq!(
            round(r#"{"4294967295":1,"4294967294":2}"#),
            r#"{"4294967294":2,"4294967295":1}"#
        );
        let mut o = JsObject::new();
        o.insert("z", JsValue::Null);
        o.insert("5", JsValue::Null);
        o.insert("1", JsValue::Null);
        o.insert("z", JsValue::Bool(true));
        assert_eq!(
            stringify(&JsValue::Object(o)),
            r#"{"1":null,"5":null,"z":true}"#
        );
    }

    #[test]
    fn invalid_json_is_refused() {
        for bad in [
            "",
            "01",
            "1.",
            ".5",
            "+1",
            "[1,]",
            "{\"a\":1,}",
            "{a:1}",
            "'x'",
            "\"\t\"",
            "nul",
            "[1] 2",
            "\"\\x\"",
            "NaN",
            "\"\\u12\"",
        ] {
            assert!(parse(bad).is_err(), "{bad:?} parsed");
        }
        let deep = "[".repeat(MAX_DEPTH + 1) + &"]".repeat(MAX_DEPTH + 1);
        assert_eq!(parse(&deep).unwrap_err().message, "nested too deep");
        let ok = "[".repeat(MAX_DEPTH) + &"]".repeat(MAX_DEPTH);
        assert!(parse(&ok).is_ok());
    }
}
