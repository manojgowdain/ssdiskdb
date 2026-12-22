//! Per-key scopes (step 13.2): what an API key may do inside its namespace.
//!
//! A key's scopes are stored as JSON in `servers.scopes` (schema v2), for
//! example `{"permissions":["read"],"keys":["cache:*"]}`. An empty value
//! means full access, as before 13.2. Permissions: `read` (operations the
//! catalog marks read-only), `write` (all others), `publish` (publish and
//! request) and `subscribe`. `keys` are Redis glob patterns over the key
//! names the application sees (inside its namespace; queue, stream and lock
//! names count as keys). A key limited by patterns cannot run operations
//! that cover the whole namespace (listing, flush, stats).
//! Design: `docs/superpowers/specs/2026-12-23-scopes.md`.
use ssdb_core::core::{CoreError, glob_matches};

/// The permission names, in the order they are stored.
pub const PERMISSIONS: [&str; 4] = ["read", "write", "publish", "subscribe"];
const MAX_PATTERNS: usize = 32;
const MAX_PATTERN: usize = 256;

/// What one API key may do. The default is full access.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rules {
    allowed: [bool; 4],
    /// Empty: every key.
    keys: Vec<String>,
}

impl Default for Rules {
    fn default() -> Self {
        Self::full()
    }
}

/// An authenticated application: its server ID and its scopes.
#[derive(Clone, Debug)]
pub struct Caller {
    /// The server ID (namespace).
    pub id: String,
    /// What it may do.
    pub rules: Rules,
}

impl Caller {
    /// A caller with full access to its namespace.
    pub fn full(id: &str) -> Self {
        Self {
            id: id.into(),
            rules: Rules::full(),
        }
    }
}

fn denied(what: String) -> CoreError {
    CoreError::Forbidden(what)
}

impl Rules {
    /// Every permission, every key.
    pub fn full() -> Self {
        Self {
            allowed: [true; 4],
            keys: vec![],
        }
    }

    /// No permission at all (for scopes that cannot be read).
    pub fn none() -> Self {
        Self {
            allowed: [false; 4],
            keys: vec![],
        }
    }

    /// Whether these rules allow everything.
    pub fn is_full(&self) -> bool {
        self.allowed.iter().all(|a| *a) && self.keys.is_empty()
    }

    /// Parses stored or submitted scopes; an empty text is full access.
    pub fn parse(text: &str) -> Result<Self, String> {
        let text = text.trim();
        if text.is_empty() {
            return Ok(Self::full());
        }
        let value: serde_json::Value =
            serde_json::from_str(text).map_err(|e| format!("Scopes must be JSON: {e}"))?;
        let object = value.as_object().ok_or("Scopes must be a JSON object")?;
        let mut rules = Self::full();
        for (field, value) in object {
            let list = value
                .as_array()
                .ok_or_else(|| format!("Scopes field '{field}' must be an array of strings"))?
                .iter()
                .map(|v| v.as_str().map(str::to_owned))
                .collect::<Option<Vec<String>>>()
                .ok_or_else(|| format!("Scopes field '{field}' must be an array of strings"))?;
            match field.as_str() {
                "permissions" => {
                    rules.allowed = [false; 4];
                    for name in &list {
                        let i = PERMISSIONS.iter().position(|p| p == name).ok_or_else(|| {
                            format!(
                                "Unknown permission '{name}': use {}",
                                PERMISSIONS.join(", ")
                            )
                        })?;
                        rules.allowed[i] = true;
                    }
                }
                "keys" => {
                    if list.len() > MAX_PATTERNS {
                        return Err(format!("At most {MAX_PATTERNS} key patterns"));
                    }
                    if list.iter().any(|p| p.is_empty() || p.len() > MAX_PATTERN) {
                        return Err(format!(
                            "Key patterns must have 1 to {MAX_PATTERN} characters"
                        ));
                    }
                    rules.keys = if list.iter().any(|p| p == "*") {
                        vec![]
                    } else {
                        list
                    };
                }
                _ => {
                    return Err(format!(
                        "Unknown scopes field '{field}': use permissions, keys"
                    ));
                }
            }
        }
        Ok(rules)
    }

    /// The stored form: empty for full access.
    pub fn to_json(&self) -> String {
        if self.is_full() {
            return String::new();
        }
        let permissions: Vec<&str> = PERMISSIONS
            .iter()
            .zip(self.allowed)
            .filter_map(|(name, allowed)| allowed.then_some(*name))
            .collect();
        let mut object = serde_json::json!({ "permissions": permissions });
        if !self.keys.is_empty() {
            object["keys"] = serde_json::json!(self.keys);
        }
        object.to_string()
    }

    fn allows(&self, permission: &str) -> bool {
        PERMISSIONS
            .iter()
            .position(|p| *p == permission)
            .is_some_and(|i| self.allowed[i])
    }

    /// Checks one data operation against the read and write permissions.
    pub fn check_operation(&self, name: &str, read_only: bool) -> Result<(), CoreError> {
        let needed = if read_only { "read" } else { "write" };
        if self.allows(needed) {
            Ok(())
        } else {
            Err(denied(format!(
                "this API key has no '{needed}' permission ({name})"
            )))
        }
    }

    /// Checks one key name (as the application sees it).
    pub fn check_key(&self, key: &str) -> Result<(), CoreError> {
        if self.keys.is_empty() || self.keys.iter().any(|p| glob_matches(p, key)) {
            Ok(())
        } else {
            Err(denied(format!("this API key may not use the key '{key}'")))
        }
    }

    /// Checks an operation that covers the whole namespace (listing, flush, stats).
    pub fn check_whole_namespace(&self, name: &str) -> Result<(), CoreError> {
        if self.keys.is_empty() {
            Ok(())
        } else {
            Err(denied(format!(
                "this API key is limited to some keys, and {name} covers the whole namespace"
            )))
        }
    }

    /// Checks publish (and request).
    pub fn check_publish(&self) -> Result<(), CoreError> {
        if self.allows("publish") {
            Ok(())
        } else {
            Err(denied("this API key has no 'publish' permission".into()))
        }
    }

    /// Checks subscribe.
    pub fn check_subscribe(&self) -> Result<(), CoreError> {
        if self.allows("subscribe") {
            Ok(())
        } else {
            Err(denied("this API key has no 'subscribe' permission".into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_store_and_check() {
        assert!(Rules::parse("").unwrap().is_full());
        assert_eq!(Rules::parse(r#"{"keys":["*"]}"#).unwrap().to_json(), "");
        let rules =
            Rules::parse(r#"{"permissions":["read"],"keys":["cache:*","user:?"]}"#).unwrap();
        assert_eq!(
            rules.to_json(),
            r#"{"keys":["cache:*","user:?"],"permissions":["read"]}"#
        );
        assert_eq!(Rules::parse(&rules.to_json()).unwrap(), rules);
        assert!(rules.check_operation("get", true).is_ok());
        assert!(matches!(
            rules.check_operation("set", false),
            Err(CoreError::Forbidden(_))
        ));
        assert!(rules.check_key("cache:a").is_ok() && rules.check_key("user:1").is_ok());
        assert!(rules.check_key("user:10").is_err() && rules.check_key("other").is_err());
        assert!(rules.check_whole_namespace("keys").is_err());
        assert!(rules.check_publish().is_err() && rules.check_subscribe().is_err());
        let writer = Rules::parse(r#"{"permissions":["write","publish"]}"#).unwrap();
        assert!(
            writer.check_operation("get", true).is_err()
                && writer.check_operation("set", false).is_ok()
        );
        assert!(writer.check_whole_namespace("flush").is_ok() && writer.check_publish().is_ok());
        for bad in [
            "[]",
            "{",
            r#"{"permissions":["admin"]}"#,
            r#"{"keys":[""]}"#,
            r#"{"limit":[]}"#,
            r#"{"keys":"a"}"#,
        ] {
            assert!(Rules::parse(bad).is_err(), "{bad}");
        }
    }
}
