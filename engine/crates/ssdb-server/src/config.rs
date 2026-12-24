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
    /// Engine database directory.
    pub path: PathBuf,
    /// Bind address for the HTTP and gRPC listeners.
    pub host: String,
    /// HTTP data API listener port.
    pub port: u16,
    /// Public gRPC data API listener port.
    pub grpc_port: u16,
    /// Loopback administration listener port.
    pub admin_port: u16,
    /// Optional authentication token for metrics requests.
    pub metrics_token: Option<String>,
    /// Allowed cross-origin HTTP clients.
    pub cors_origins: Option<String>,
    /// Reject mutations when enabled.
    pub read_only: bool,
    /// Write durability mode, either async or sync.
    pub durability: String,
    /// Memory for caches and write buffers in bytes, divided by [`crate::memory`]. Unset: chosen
    /// from the memory of this machine.
    pub memory: Option<usize>,
    /// Most values kept in memory for reads (0: no value cache).
    pub cache: Option<usize>,
    /// Cache eviction policy, either lru or lfu.
    pub cache_policy: String,
    /// Most memory for the value cache in bytes, instead of its share of `memory`.
    pub cache_max_bytes: Option<usize>,
    /// LevelDB Bloom filter bits per key (zero: no filters). At 10 bits a table file is read for
    /// about 1 in 100 keys it does not hold. Files written without filters stay readable and get
    /// them when they are compacted.
    pub bloom_bits_per_key: u8,
    /// LevelDB block cache in bytes, instead of its share of `memory`.
    pub block_cache_size: Option<usize>,
    /// LevelDB write buffer in bytes: writes are sorted in memory (they are in the log on disk
    /// already) before they become a table file. Up to two exist at a time. Unset: its share of
    /// `memory`.
    pub write_buffer_size: Option<usize>,
    /// PEM private key for HTTP and gRPC TLS.
    pub tls_key: Option<PathBuf>,
    /// PEM certificate chain for HTTP and gRPC TLS.
    pub tls_cert: Option<PathBuf>,
    /// Optional Redis-compatible RESP listener port.
    pub resp_port: Option<u16>,
    /// RESP listener bind address.
    pub resp_host: String,
    /// Optional password for access to the main RESP namespace.
    pub resp_password: Option<String>,
    /// PEM private key for RESP TLS.
    pub resp_key: Option<PathBuf>,
    /// PEM certificate chain for RESP TLS.
    pub resp_cert: Option<PathBuf>,
    /// Optional PEM CA certificates for mutual TLS on RESP.
    pub resp_ca: Option<PathBuf>,
    /// Directory for automatic backup files.
    pub backup_dir: Option<PathBuf>,
    /// Automatic backup interval in minutes.
    pub backup_interval: Option<u64>,
    /// Number of automatic backups to retain.
    pub backup_keep: Option<usize>,
    /// Keyspace events to publish, like Redis' `notify-keyspace-events`
    /// (empty: none).
    pub notify_keyspace_events: String,
    /// Key file for the secrets stored encrypted (step 13.3); default
    /// `<path>/ssdiskdb-secrets.key`, created when missing.
    pub secrets_key_file: Option<PathBuf>,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            path: "ssdb-local-db".into(),
            host: "127.0.0.1".into(),
            port: 8971,
            grpc_port: 8972,
            admin_port: 8973,
            metrics_token: None,
            cors_origins: None,
            read_only: false,
            durability: "async".into(),
            memory: None,
            cache: None,
            cache_policy: "lru".into(),
            cache_max_bytes: None,
            bloom_bits_per_key: 10,
            block_cache_size: None,
            write_buffer_size: None,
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
            notify_keyspace_events: String::new(),
            secrets_key_file: None,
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
            ("memory", "MEMORY"),
            ("cache", "CACHE_ENTRIES"),
            ("cache_policy", "CACHE_POLICY"),
            ("cache_max_bytes", "CACHE_MAX_BYTES"),
            ("bloom_bits_per_key", "BLOOM_BITS_PER_KEY"),
            ("block_cache_size", "BLOCK_CACHE_SIZE"),
            ("write_buffer_size", "WRITE_BUFFER_SIZE"),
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
            ("notify_keyspace_events", "NOTIFY_KEYSPACE_EVENTS"),
            ("secrets_key_file", "SECRETS_KEY_FILE"),
        ] {
            if let Some(value) = flags
                .remove(name)
                .or_else(|| environment.get(&format!("SSDISKDB_{env}")).cloned())
            {
                let value = match name {
                    "port" | "grpc_port" | "admin_port" | "memory" | "cache" | "cache_max_bytes"
                    | "resp_port" | "backup_interval" | "backup_keep" | "bloom_bits_per_key"
                    | "block_cache_size" | "write_buffer_size" => toml::Value::Integer(
                        value
                            .parse::<u64>()
                            .ok()
                            .filter(|n| *n > 0 || matches!(name, "cache" | "bloom_bits_per_key") || name.ends_with("port"))
                            .and_then(|n| i64::try_from(n).ok())
                            .ok_or_else(|| {
                                format!(
                                    "--{} (or SSDISKDB_{env}) must be a positive whole number, not {value:?}",
                                    name.replace('_', "-")
                                )
                            })?,
                    ),
                    "read_only" => toml::Value::Boolean(value.parse().map_err(|_| {
                        format!("--read-only (or SSDISKDB_{env}) must be true or false, not {value:?}")
                    })?),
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
        ssdb_core::keyspace::parse_flags(&self.notify_keyspace_events)
            .map_err(|e| format!("--notify-keyspace-events: {}", e.message()))?;
        if !matches!(self.cache_policy.as_str(), "lru" | "lfu") {
            return Err("Invalid cache policy".into());
        }
        for (flag, value) in [
            ("--cache-max-bytes", self.cache_max_bytes),
            (
                "--backup-interval",
                self.backup_interval.map(|n| n as usize),
            ),
            ("--backup-keep", self.backup_keep),
        ] {
            if value == Some(0) {
                return Err(format!("{flag} must be a positive whole number").into());
            }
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
    /// The memory for each cache and buffer: settings first, then shares of the budget.
    pub fn shares(&self) -> crate::memory::Shares {
        let budget = self
            .memory
            .unwrap_or_else(|| crate::memory::automatic(crate::memory::total()));
        let shares = crate::memory::divide(budget);
        crate::memory::Shares {
            value_cache: match self.cache {
                Some(0) => 0,
                _ => self.cache_max_bytes.unwrap_or(shares.value_cache),
            },
            block_cache: self.block_cache_size.unwrap_or(shares.block_cache),
            write_buffer: self.write_buffer_size.unwrap_or(shares.write_buffer),
        }
    }
    /// LevelDB's settings.
    pub fn level_options(&self) -> ssdb_storage::leveldb::Options {
        let shares = self.shares();
        ssdb_storage::leveldb::Options {
            bloom_bits_per_key: self.bloom_bits_per_key,
            block_cache_size: shares.block_cache,
            write_buffer_size: shares.write_buffer,
            ..Default::default()
        }
    }
    /// Translate storage-related settings to the core.
    pub fn core_options(&self) -> CoreOptions {
        let value_cache = self.shares().value_cache;
        CoreOptions {
            read_only: self.read_only,
            sync: self.durability == "sync",
            cache: (value_cache > 0).then(|| CacheOptions {
                max_entries: self.cache.unwrap_or(1_000_000),
                max_bytes: value_cache,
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
