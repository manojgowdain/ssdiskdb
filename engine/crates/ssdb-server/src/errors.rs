//! Error mapping shared by transport adapters.
use axum::http::StatusCode;
use ssdb_core::{core::CoreError, js_json};

/// Legacy RPC uses HTTP 500 for read-only writes; REST uses 503.
pub fn status(error: &CoreError, rest: bool) -> StatusCode {
    match error {
        CoreError::ReadOnly(_) if rest => StatusCode::SERVICE_UNAVAILABLE,
        CoreError::Forbidden(_) => StatusCode::FORBIDDEN,
        CoreError::Limited(_) => StatusCode::TOO_MANY_REQUESTS,
        CoreError::Type(_) | CoreError::Range(_) | CoreError::Syntax(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}
/// Keep the V8-style syntax diagnostics used by the legacy JSON RPC clients.
pub fn parse(text: &str) -> Result<js_json::JsValue, String> {
    js_json::parse(text).map_err(|err| {
        let mut offset = err.offset.min(text.len());
        while !text.is_char_boundary(offset) {
            offset -= 1;
        }
        if err.message == "unexpected token" {
            let rest = &text[offset..];
            if let Some(literal) = match rest.as_bytes().first() {
                Some(b'n') => Some("null"),
                Some(b't') => Some("true"),
                Some(b'f') => Some("false"),
                _ => None,
            } {
                offset += rest
                    .bytes()
                    .zip(literal.bytes())
                    .take_while(|(a, b)| a == b)
                    .count();
            }
        }
        let prefix = &text[..offset];
        let pos = prefix.encode_utf16().count();
        let at = |msg: &str| format!("{msg} in JSON at position {pos}");
        match err.message {
            "expected a string key" => {
                if prefix.trim_end().ends_with(',') {
                    at("Expected double-quoted property name")
                } else {
                    at("Expected property name or '}'")
                }
            }
            "expected ':'" => at("Expected ':' after property name"),
            "expected ',' or ']'" => at("Expected ',' or ']' after array element"),
            "expected ',' or '}'" => at("Expected ',' or '}' after property value"),
            "unexpected text after the value" => {
                format!("Unexpected non-whitespace character after JSON at position {pos}")
            }
            "unterminated string" => at("Unterminated string"),
            "control character in string" => at("Bad control character in string literal"),
            "bad escape" => at("Bad escaped character"),
            "short \\u escape" | "bad \\u escape" => at("Bad Unicode escape"),
            "expected a digit after '.'" => at("Unterminated fractional number"),
            "expected a digit in the exponent" => at("Exponent part is missing a number"),
            "expected a digit" => at("No number after minus sign"),
            _ if offset == text.len() => "Unexpected end of JSON input".into(),
            _ if matches!(
                text,
                "undefined" | "NaN" | "Infinity" | "-Infinity" | "[object Object]"
            ) =>
            {
                format!("\"{text}\" is not valid JSON")
            }
            _ => {
                let token = text[offset..].chars().next().unwrap_or('?');
                let sample = if text.encode_utf16().count() <= 20 {
                    format!("\"{text}\"")
                } else {
                    format!("...\"{}\"...", text.chars().take(20).collect::<String>())
                };
                format!("Unexpected token '{token}', {sample} is not valid JSON")
            }
        }
    })
}
