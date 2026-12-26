//! Storage key layout, identical to SSDiskDB 0.5 (`legacy/node-0.x/core/keys.ts`).
//!
//! ```text
//! One record per key:  <kind>:<name>              kind is s, l, st, pf, geo, x, json or rl
//! Hash field:          h:<escaped name>:<field>
//! Sorted-set member:   z:<escaped name>:<member>
//! Sorted-set index:    zs:<escaped name>:<16 hex score>:<member>   (derived)
//! TTL index:           ttl/<expiresAt, 19 digits>/<full data key>  (derived)
//! Remote client:       the name starts with client:<encoded server id>:
//! ```
//!
//! In hash, sorted-set and index keys, `%` and `:` in the name are percent-encoded, so the
//! name ends at the first `:` and `hset("a:b", "c")` and `hset("a", "b:c")` are different
//! records. Escaping commutes with concatenation, so every key whose name starts with a
//! prefix shares one storage prefix ([`storage_prefix`]).
//!
//! Every function returns exactly what the TypeScript function of the same name returns;
//! `tests/keys.rs` checks them against Node-generated golden values.

/// Prefix of string records.
pub const PREFIX_STRING: &str = "s";
/// Prefix of hash field records.
pub const PREFIX_HASH: &str = "h";
/// Prefix of sorted-set member records.
pub const PREFIX_ZSET: &str = "z";
/// First segment of a remote server's namespace.
pub const PREFIX_CLIENT: &str = "client";
/// Prefix of config records.
pub const PREFIX_CONFIG: &str = "config";
/// Prefix of the TTL expiration index.
pub const PREFIX_TTL_INDEX: &str = "ttl";
/// Prefix of the sorted-set score index.
pub const PREFIX_ZSET_INDEX: &str = "zs";

/// The storage prefix of every data kind, in the order the dashboard lists them.
pub const DATA_PREFIXES: [&str; 10] = ["s", "h", "z", "l", "st", "pf", "geo", "x", "json", "rl"];

/// Derived key families: never listed as data, never backed up.
pub const DERIVED_PREFIXES: [&str; 2] = ["zs:", "ttl/"];

/// The kinds whose records carry a field or member after the escaped name.
fn is_field_kind(kind: &str) -> bool {
    kind == "h" || kind == "z"
}

/// The three kinds of the legacy [`data_key`] and [`client_data_key`] helpers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// `s:`
    String,
    /// `h:`
    Hash,
    /// `z:` (but see [`data_key`])
    Zset,
}

/// 0.x's first key helper, unused by the 0.5 engine and kept for parity: like 0.5 it
/// writes `h:` for [`Kind::Zset`] and does not escape the name.
pub fn data_key(kind: Kind, name: &str, key: Option<&str>) -> String {
    let prefix = if kind == Kind::String {
        PREFIX_STRING
    } else {
        PREFIX_HASH
    };
    match key {
        None => format!("{prefix}:{name}"),
        Some(k) => format!("{prefix}:{name}:{k}"),
    }
}

/// The logical-key prefix of a remote server's namespace: `client:<id>:`, with `%` and `:` in
/// the id percent-encoded so an id such as `::1` cannot be read as a shorter id.
pub fn server_namespace_prefix(server_id: &str) -> String {
    format!("{PREFIX_CLIENT}:{}:", escape_key_name(server_id))
}

/// Reverses the encoding of [`server_namespace_prefix`] for one id segment.
pub fn decode_server_id(encoded: &str) -> String {
    unescape_key_name(encoded)
}

/// Escapes `%` and `:` in a hash or sorted-set name.
pub fn escape_key_name(name: &str) -> String {
    name.replace('%', "%25").replace(':', "%3A")
}

/// Prefixes of records that belong to a logical key but are not data of their
/// own: stream consumer groups (`xg:`, 12.3), job queues (`q:`, 12.5), locks
/// (`lk:`) and leader elections (`le:`, 12.6). The name after the prefix is
/// escaped with [`escape_key_name`].
pub const SIDE_RECORD_PREFIXES: [&str; 4] = ["xg", "q", "lk", "le"];

/// The logical name of a side record (`<prefix>:<escaped name>`).
pub fn parse_side_record_key(raw_key: &str) -> Option<String> {
    let (kind, rest) = raw_key.split_once(':')?;
    SIDE_RECORD_PREFIXES
        .contains(&kind)
        .then(|| unescape_key_name(rest))
}

/// Reads the storage key of any record a backup holds: a data record or a side record.
/// `None` for derived indexes, configuration and unknown keys.
pub fn parse_record_key(raw_key: &str) -> Option<ParsedStorageKey> {
    parse_storage_key(raw_key).or_else(|| {
        Some(ParsedStorageKey {
            name: parse_side_record_key(raw_key)?,
            kind: raw_key.split_once(':')?.0.into(),
            field: None,
        })
    })
}

/// The type name of a data or side record kind, as exports and integrity checks write it.
pub fn record_type_name(kind: &str) -> Option<&'static str> {
    kind_type_name(kind).or(match kind {
        "xg" => Some("consumer-groups"),
        "q" => Some("queue"),
        "lk" => Some("lock"),
        "le" => Some("leader"),
        _ => None,
    })
}

/// Reverses [`escape_key_name`] (`%3A` first, then `%25`, as 0.5 does).
pub fn unescape_key_name(escaped: &str) -> String {
    escaped.replace("%3A", ":").replace("%25", "%")
}

/// The storage key of a record. For hashes and sorted sets, `field` names the field or
/// member; without it the result is the prefix shared by all of them.
pub fn storage_key(kind: &str, name: &str, field: Option<&str>) -> String {
    if is_field_kind(kind) {
        format!("{kind}:{}:{}", escape_key_name(name), field.unwrap_or(""))
    } else {
        format!("{kind}:{name}")
    }
}

/// The storage prefix of every record of `kind` whose logical name starts with `name_prefix`.
pub fn storage_prefix(kind: &str, name_prefix: &str) -> String {
    if is_field_kind(kind) {
        format!("{kind}:{}", escape_key_name(name_prefix))
    } else {
        format!("{kind}:{name_prefix}")
    }
}

/// A data record's storage key, read back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedStorageKey {
    /// The kind prefix (`s`, `h`, ...).
    pub kind: String,
    /// The logical key name, including any `client:<id>:` namespace prefix.
    pub name: String,
    /// Hash field or sorted-set member.
    pub field: Option<String>,
}

/// Reads a data record's storage key; `None` for TTL index, sorted-set index and unknown keys.
pub fn parse_storage_key(raw_key: &str) -> Option<ParsedStorageKey> {
    let (kind, rest) = raw_key.split_once(':')?;
    if !DATA_PREFIXES.contains(&kind) {
        return None;
    }
    if !is_field_kind(kind) {
        return Some(ParsedStorageKey {
            kind: kind.into(),
            name: rest.into(),
            field: None,
        });
    }
    let (name, field) = rest.split_once(':')?;
    Some(ParsedStorageKey {
        kind: kind.into(),
        name: unescape_key_name(name),
        field: Some(field.into()),
    })
}

/// The storage key with its name unescaped, as people read it: the hash `app:user` field
/// `name` is stored as `h:app%3Auser:name` and reads as `h:app:user:name`. Other keys come
/// back unchanged.
pub fn readable_storage_key(raw_key: &str) -> String {
    match parse_storage_key(raw_key) {
        Some(ParsedStorageKey {
            kind,
            name,
            field: Some(field),
        }) => format!("{kind}:{name}:{field}"),
        _ => raw_key.into(),
    }
}

/// A logical name split into the remote server that owns it and its key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Namespaced {
    /// The server id, or `Local` for a name outside every `client:<id>:` namespace.
    pub server: String,
    /// The key inside the namespace.
    pub key: String,
}

/// Splits a logical name into the remote server that owns it (`Local` for none) and its key.
pub fn split_namespace(name: &str) -> Namespaced {
    if let Some(rest) = name.strip_prefix("client:") {
        if let Some(end) = rest.find(':').filter(|&end| end > 0) {
            return Namespaced {
                server: decode_server_id(&rest[..end]),
                key: rest[end + 1..].into(),
            };
        }
    }
    Namespaced {
        server: "Local".into(),
        key: name.into(),
    }
}

/// The type name `type()` reports for a storage kind.
pub fn kind_type_name(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "s" => "string",
        "h" => "hash",
        "z" => "zset",
        "l" => "list",
        "st" => "set",
        "pf" => "pf",
        "geo" => "geo",
        "x" => "stream",
        "json" => "json",
        "rl" => "ratelimit",
        _ => return None,
    })
}

/// 0.x helper, unused by the 0.5 engine: the storage key of `name` (and `key`, for hashes and
/// sorted sets) in the namespace of `server_id`.
pub fn client_data_key(kind: Kind, server_id: &str, name: &str, key: Option<&str>) -> String {
    let full = format!("{}{name}", server_namespace_prefix(server_id));
    match kind {
        Kind::String => storage_key(PREFIX_STRING, &full, None),
        Kind::Hash => storage_key(PREFIX_HASH, &full, key),
        Kind::Zset => storage_key(PREFIX_ZSET, &full, key),
    }
}

/// The key of a config record.
pub fn config_key(suffix: &str) -> String {
    format!("{PREFIX_CONFIG}:{suffix}")
}

/// The TTL index key `ttl/<expiresAt, 19 digits>/<full data key>`; a negative time counts as 0.
/// The data key follows verbatim, so parse by the first two slashes only.
pub fn ttl_index_key(expires_at: i64, full_data_key: &str) -> String {
    format!(
        "{PREFIX_TTL_INDEX}/{:019}/{full_data_key}",
        expires_at.max(0)
    )
}

/// The inclusive range of every index entry with expiresAt <= `now_ms`: `(gte, lte)`.
/// The upper end is `ttl/<now>/` followed by U+FFFF, as in 0.5 (every data key after the
/// slash starts with an ASCII prefix, so it sorts below `EF BF BF`).
pub fn ttl_index_range(now_ms: u64) -> (String, String) {
    (
        format!("{PREFIX_TTL_INDEX}/{:019}/", 0),
        format!("{PREFIX_TTL_INDEX}/{now_ms:019}/\u{FFFF}"),
    )
}

/// What a raw key holds, by its prefix (0.x helper, unused by the 0.5 engine).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawKind {
    /// `s:`
    String,
    /// `h:`
    Hash,
    /// `z:`
    Zset,
    /// `s:client:`, `h:client:` or `z:client:`
    Client,
    /// `config:`
    Config,
    /// Anything else.
    Unknown,
}

/// The kind of a raw key, by prefix.
pub fn parse_kind(raw_key: &str) -> RawKind {
    for p in ["s:client:", "h:client:", "z:client:"] {
        if raw_key.starts_with(p) {
            return RawKind::Client;
        }
    }
    if raw_key.starts_with("s:") {
        RawKind::String
    } else if raw_key.starts_with("h:") {
        RawKind::Hash
    } else if raw_key.starts_with("z:") {
        RawKind::Zset
    } else if raw_key.starts_with("config:") {
        RawKind::Config
    } else {
        RawKind::Unknown
    }
}

/// The 16 hex digits of a score in the sorted-set index: the IEEE-754 double (`-0` as `0`)
/// with its sign bit set for positive numbers, all bits inverted for negative ones, so the
/// bytes sort exactly like the numbers.
pub fn encode_score(score: f64) -> String {
    let bits = if score == 0.0 { 0 } else { score.to_bits() };
    let ordered = if bits >> 63 == 1 {
        !bits
    } else {
        bits | 1 << 63
    };
    format!("{ordered:016x}")
}

/// Reverses [`encode_score`]; `None` unless `hex` is 16 hex digits.
pub fn decode_score(hex: &str) -> Option<f64> {
    if hex.len() != 16 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let ordered = u64::from_str_radix(hex, 16).ok()?;
    let bits = if ordered >> 63 == 1 {
        ordered & !(1 << 63)
    } else {
        !ordered
    };
    Some(f64::from_bits(bits))
}

/// Every index row of the sorted set `name` starts with this.
pub fn zset_index_prefix(name: &str) -> String {
    format!("{PREFIX_ZSET_INDEX}:{}:", escape_key_name(name))
}

/// Exclusive upper bound of every index row of `name` (`:` + 1 is `;`).
pub fn zset_index_end(name: &str) -> String {
    format!("{PREFIX_ZSET_INDEX}:{};", escape_key_name(name))
}

/// The index row of `member` with `score` in the sorted set `name`.
pub fn zset_index_key(name: &str, score: f64, member: &str) -> String {
    format!(
        "{}{}:{member}",
        zset_index_prefix(name),
        encode_score(score)
    )
}

/// An index row, read back.
#[derive(Debug, Clone, PartialEq)]
pub struct ZsetIndexEntry {
    /// The set's logical name.
    pub name: String,
    /// The score.
    pub score: f64,
    /// The member.
    pub member: String,
}

/// Parses an index row; `prefix` is `zset_index_prefix(name)`. Returns `(score, member)`.
pub fn parse_zset_index_key(raw_key: &str, prefix: &str) -> Option<(f64, String)> {
    let rest = raw_key.strip_prefix(prefix)?;
    if rest.len() < 17 || rest.as_bytes()[16] != b':' {
        return None;
    }
    Some((decode_score(&rest[..16])?, rest[17..].into()))
}

/// Parses any index row into its set name, score and member.
pub fn parse_any_zset_index_key(raw_key: &str) -> Option<ZsetIndexEntry> {
    let rest = raw_key.strip_prefix("zs:")?;
    let end = rest.find(':')?;
    let name = unescape_key_name(&rest[..end]);
    let (score, member) = parse_zset_index_key(raw_key, &zset_index_prefix(&name))?;
    Some(ZsetIndexEntry {
        name,
        score,
        member,
    })
}

/// The storage prefix of every index row of the sets whose names start with `name_prefix`.
pub fn zset_index_name_prefix(name_prefix: &str) -> String {
    format!("{PREFIX_ZSET_INDEX}:{}", escape_key_name(name_prefix))
}

/// True for TTL index and sorted-set index rows.
pub fn is_derived_key(raw_key: &str) -> bool {
    raw_key.starts_with("ttl/") || raw_key.starts_with("zs:")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_with_colons_do_not_collide() {
        assert_ne!(
            storage_key("h", "a:b", Some("c")),
            storage_key("h", "a", Some("b:c"))
        );
        assert_eq!(storage_key("h", "a:b", Some("c")), "h:a%3Ab:c");
        assert_eq!(storage_key("s", "a:b", Some("ignored")), "s:a:b");
        assert!(
            storage_key("h", "app:user1", Some("f")).starts_with(&storage_prefix("h", "app:user"))
        );
    }

    #[test]
    fn ipv6_server_ids_round_trip() {
        let name = format!("{}key:part", server_namespace_prefix("::1"));
        assert_eq!(name, "client:%3A%3A1:key:part");
        assert_eq!(
            split_namespace(&name),
            Namespaced {
                server: "::1".into(),
                key: "key:part".into()
            }
        );
        assert_eq!(split_namespace("client::x").server, "Local");
    }

    #[test]
    fn scores_sort_like_numbers_and_round_trip() {
        let scores = [
            f64::NEG_INFINITY,
            -1e300,
            -1.5,
            -5e-324,
            0.0,
            5e-324,
            0.5,
            1.0,
            1e300,
            f64::INFINITY,
        ];
        let encoded: Vec<String> = scores.iter().map(|&s| encode_score(s)).collect();
        assert!(encoded.windows(2).all(|w| w[0] < w[1]), "{encoded:?}");
        for s in scores {
            assert_eq!(decode_score(&encode_score(s)), Some(s));
        }
        assert_eq!(encode_score(-0.0), encode_score(0.0));
        assert_eq!(encode_score(0.0), "8000000000000000");
        assert_eq!(decode_score("xyz"), None);
    }

    #[test]
    fn ttl_keys_have_19_digits() {
        assert_eq!(
            ttl_index_key(1700000000000, "s:a/b"),
            "ttl/0000001700000000000/s:a/b"
        );
        assert_eq!(ttl_index_key(-5, "s:a"), "ttl/0000000000000000000/s:a");
        let (gte, lte) = ttl_index_range(1700000000000);
        assert!(
            gte.as_str() <= "ttl/0000001700000000000/s:a"
                && "ttl/0000001700000000000/s:a" <= lte.as_str()
        );
        assert!("ttl/0000001700000000001/s:a" > lte.as_str());
    }
}
