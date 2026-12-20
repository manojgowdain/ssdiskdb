use serde::Deserialize;
use ssdb_core::{
    cache::{CacheOptions, Policy},
    core::CoreOptions,
};
use std::{collections::BTreeMap, path::PathBuf};

/// Engine configuration. Overrides are applied in file, environment, flag order.
#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub path: PathBuf,
    pub host: String,
    pub port: u16,
    pub grpc_port: u16,
    /// Loopback administration listener port.
    pub admin_port: u16,
    pub metrics_token: Option<String>,
    pub cors_origins: Option<String>,
    pub read_only: bool,
    pub durability: String,
    pub cache: Option<usize>,
    pub cache_policy: String,
    pub cache_max_bytes: Option<usize>,
    /// LevelDB Bloom filter bits per key (zero disables it).
    pub bloom_bits_per_key: u8,
    /// LevelDB block cache in bytes.
    pub block_cache_size: usize,
    pub tls_key: Option<PathBuf>,
    pub tls_cert: Option<PathBuf>,
    pub resp_port: Option<u16>,
    pub resp_host: String,
    pub resp_password: Option<String>,
    pub resp_key: Option<PathBuf>,
    pub resp_cert: Option<PathBuf>,
    pub resp_ca: Option<PathBuf>,
    pub backup_dir: Option<PathBuf>,
    pub backup_interval: Option<u64>,
    pub backup_keep: Option<usize>,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            path: "ssdb-local-db".into(),
            host: "0.0.0.0".into(),
            port: 8971,
            grpc_port: 8972,
            admin_port: 8973,
            metrics_token: None,
            cors_origins: None,
            read_only: false,
            durability: "async".into(),
            cache: None,
            cache_policy: "lru".into(),
            cache_max_bytes: None,
            bloom_bits_per_key: 0,
            block_cache_size: 8 << 20,
            tls_key: None,
            tls_cert: None,
            resp_port: None,
            resp_host: "127.0.0.1".into(),
            resp_password: None,
            resp_key: None,
            resp_cert: None,
            resp_ca: None,
            backup_dir: None,
            backup_interval: None,
            backup_keep: None,
        }
    }
}
impl Config {
    /// Load TOML, then environment variables, then CLI flags.
    pub fn load(
        args: impl IntoIterator<Item = String>,
        environment: BTreeMap<String, String>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let mut args = args.into_iter().peekable();
        if args.peek().is_some_and(|s| s == "start") {
            args.next();
        }
        let mut flags = BTreeMap::new();
        while let Some(flag) = args.next() {
            let name = flag
                .strip_prefix("--")
                .ok_or("Expected a flag")?
                .replace('-', "_");
            let value = if name == "read_only" {
                "true".into()
            } else {
                args.next()
                    .ok_or_else(|| format!("Missing value for {flag}"))?
            };
            if flags.insert(name, value).is_some() {
                return Err("Duplicate option".into());
            }
        }
        let file = flags
            .remove("config")
            .or_else(|| environment.get("SSDISKDB_CONFIG").cloned());
        let mut table: toml::Table = match file {
            Some(path) => toml::from_str(&std::fs::read_to_string(path)?)?,
            None => toml::Table::new(),
        };
        for (name, env) in [
            ("path", "DATA_DIR"),
            ("host", "HOST"),
            ("port", "PORT"),
            ("grpc_port", "GRPC_PORT"),
            ("admin_port", "ADMIN_PORT"),
            ("metrics_token", "METRICS_TOKEN"),
            ("cors_origins", "CORS_ORIGINS"),
            ("read_only", "READ_ONLY"),
            ("durability", "DURABILITY"),
            ("cache", "CACHE_ENTRIES"),
            ("cache_policy", "CACHE_POLICY"),
            ("cache_max_bytes", "CACHE_MAX_BYTES"),
            ("bloom_bits_per_key", "BLOOM_BITS_PER_KEY"),
            ("block_cache_size", "BLOCK_CACHE_SIZE"),
            ("tls_key", "TLS_KEY"),
            ("tls_cert", "TLS_CERT"),
            ("resp_port", "RESP_PORT"),
            ("resp_host", "RESP_HOST"),
            ("resp_password", "RESP_PASSWORD"),
            ("resp_key", "RESP_KEY"),
            ("resp_cert", "RESP_CERT"),
            ("resp_ca", "RESP_CA"),
            ("backup_dir", "BACKUP_DIR"),
            ("backup_interval", "BACKUP_INTERVAL_MINUTES"),
            ("backup_keep", "BACKUP_KEEP"),
        ] {
            if let Some(value) = flags
                .remove(name)
                .or_else(|| environment.get(&format!("SSDISKDB_{env}")).cloned())
            {
                let value = match name {
                    "port" | "grpc_port" | "admin_port" | "cache" | "cache_max_bytes"
                    | "resp_port" | "backup_interval" | "backup_keep" | "bloom_bits_per_key"
                    | "block_cache_size" => toml::Value::Integer(value.parse()?),
                    "read_only" => toml::Value::Boolean(value.parse()?),
                    _ => toml::Value::String(value),
                };
                table.insert(name.into(), value);
            }
        }
        if let Some(key) = flags.keys().next() {
            return Err(format!("Unknown option {key}").into());
        }
        let config: Self = toml::Value::Table(table).try_into()?;
        config.validate()?;
        Ok(config)
    }
    fn validate(&self) -> Result<(), Box<dyn std::error::Error>> {
        if !matches!(self.durability.as_str(), "async" | "sync") {
            return Err("Invalid durability".into());
        }
        if !matches!(self.cache_policy.as_str(), "lru" | "lfu") {
            return Err("Invalid cache policy".into());
        }
        if self.cache == Some(0)
            || self.cache_max_bytes == Some(0)
            || self.backup_interval == Some(0)
            || self.backup_keep == Some(0)
        {
            return Err("Numeric options must be positive".into());
        }
        if self.tls_key.is_some() != self.tls_cert.is_some()
            || self.resp_key.is_some() != self.resp_cert.is_some()
        {
            return Err("HTTPS requires both --tls-key and --tls-cert (RESP TLS also requires both --resp-key and --resp-cert)".into());
        }
        if self.backup_dir.is_some() != self.backup_interval.is_some() {
            return Err("Backup directory and interval must be provided together".into());
        }
        Ok(())
    }
    /// Translate storage-related settings to the core.
    pub fn core_options(&self) -> CoreOptions {
        CoreOptions {
            read_only: self.read_only,
            sync: self.durability == "sync",
            cache: self.cache.map(|max_entries| CacheOptions {
                max_entries,
                max_bytes: self.cache_max_bytes.unwrap_or(0),
                policy: if self.cache_policy == "lfu" {
                    Policy::Lfu
                } else {
                    Policy::Lru
                },
                ..Default::default()
            }),
            ..Default::default()
        }
    }
}
