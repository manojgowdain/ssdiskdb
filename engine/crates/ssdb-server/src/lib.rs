//! SSDiskDB server startup and shutdown.
use ssdb_core::core::Core;
use ssdb_storage::LevelStorage;
use std::sync::Arc;

pub mod access;
pub mod added;
pub mod admin;
mod admin_backup;
pub mod auth;
pub mod catalog;
/// Server configuration.
pub mod config;
mod control;
pub mod errors;
pub mod grpc;
pub mod http;
pub mod locks_api;
pub mod memory;
pub mod queues_api;
/// Request tracing and OTLP configuration.
pub mod request_tracing;
mod resp;
mod rest;
pub mod rpc;
pub mod scope;
pub mod streams_api;
mod telemetry;
pub mod wire;
/// Engine version.
pub const VERSION: &str = match option_env!("SSDISKDB_VERSION") {
    Some(version) => version, // a release build: bundles.yml and docker/Dockerfile
    None => env!("CARGO_PKG_VERSION"),
};

// Keep the existing ring provider until the engine's TLS provider can be
// migrated across all supported platforms together.
#[allow(deprecated)]
fn ring_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

/// Lets this process open as many files as the system allows it without extra rights (up to
/// 65,536). LevelDB keeps up to 1,000 table files open and uses at most a fifth of the limit
/// for them; with the usual 1,024 it would reopen a file for many reads of a large database.
pub fn raise_open_file_limit() {
    #[cfg(unix)]
    {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: both calls only use the structure passed to them.
        unsafe {
            if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) == 0 {
                let wanted = limit.rlim_max.min(65_536);
                if limit.rlim_cur < wanted {
                    limit.rlim_cur = wanted;
                    // Refused: the old limit stays, which only costs speed.
                    libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
                }
            }
        }
    }
}

/// Open the engine, start the expiry worker, and release storage on shutdown.
pub async fn run(
    config: config::Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> Result<(), Box<dyn std::error::Error>> {
    let _ = ring_provider().install_default();
    let tls_pem = match (&config.tls_cert, &config.tls_key) {
        (Some(cert), Some(key)) => {
            Some((tokio::fs::read(cert).await?, tokio::fs::read(key).await?))
        }
        (None, None) => match tokio::fs::read(config.path.join("admin-tls.json")).await {
            Ok(bytes) => {
                let v: serde_json::Value = serde_json::from_slice(&bytes)?;
                Some((
                    v["cert"]
                        .as_str()
                        .ok_or("Missing TLS certificate")?
                        .as_bytes()
                        .to_vec(),
                    v["key"]
                        .as_str()
                        .ok_or("Missing TLS key")?
                        .as_bytes()
                        .to_vec(),
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        },
        _ => return Err("HTTPS requires both --tls-key and --tls-cert".into()),
    };
    let tls = match &tls_pem {
        Some((cert, key)) => {
            Some(axum_server::tls_rustls::RustlsConfig::from_pem(cert.clone(), key.clone()).await?)
        }
        None => None,
    };
    let shares = config.shares();
    let core = Arc::new(
        Core::<LevelStorage>::open_level(
            &config.path,
            config.core_options(),
            config.level_options(),
        )
        .await?,
    );
    core.set_keyspace_events(&config.notify_keyspace_events)
        .map_err(|e| e.message())?;
    let auth = Arc::new(auth::AuthStore::open(&config.path).map_err(|e| e.to_string())?);
    let sweeper = core.start_sweeper(1000, ssdb_core::core::DEFAULT_SWEEP_BATCH);
    let listener = tokio::net::TcpListener::bind((config.host.as_str(), config.port)).await?;
    let address = listener.local_addr()?;
    let grpc_listener =
        tokio::net::TcpListener::bind((config.host.as_str(), config.grpc_port)).await?;
    let grpc_address = grpc_listener.local_addr()?;
    let admin_listener = tokio::net::TcpListener::bind(("127.0.0.1", config.admin_port)).await?;
    let admin_address = admin_listener.local_addr()?;
    let token = admin::token_file(&config.path)?;
    let (stop, rx) = tokio::sync::watch::channel(false);
    let registry = auth.clone();
    let mut registry_stop = rx.clone();
    let registry_task = async move {
        loop {
            if *registry_stop.borrow() {
                return Ok::<(), std::io::Error>(());
            }
            tokio::select! {
                _ = registry_stop.changed() => return Ok(()),
                _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {}
            }
            let registry = registry.clone();
            match tokio::task::spawn_blocking(move || registry.refresh_external()).await {
                Ok(Ok(())) => {}
                Ok(Err(err)) => tracing::warn!(%err, "API key registry refresh failed"),
                Err(err) => tracing::warn!(%err, "API key registry refresh task failed"),
            }
        }
    };
    let activity = http::Activity::default();
    // Schema v2 keeps the object storage secret encrypted with a key file.
    let secrets = if auth.hashed() {
        let file = config
            .secrets_key_file
            .clone()
            .unwrap_or_else(|| config.path.join(ssdb_core::secrets::KEY_FILE));
        Some(Arc::new(
            ssdb_core::secrets::SecretBox::load_or_create(&file).map_err(|e| e.message())?,
        ))
    } else {
        None
    };
    let backups = admin_backup::Backups::new(
        core.clone(),
        &config.path,
        secrets,
        config
            .backup_dir
            .clone()
            .unwrap_or_else(|| config.path.join("backups")),
    )?;
    if let Some(interval) = config.backup_interval {
        backups
            .manager
            .set_schedule(ssdb_core::backup_manager::Schedule {
                enabled: true,
                interval_minutes: interval,
                keep: config.backup_keep.unwrap_or(7),
                upload: false,
            })?;
    }
    let resp_listener = if let Some(port) = config.resp_port {
        if !matches!(config.resp_host.as_str(), "127.0.0.1" | "::1")
            && (config.resp_key.is_none()
                || config.resp_password.as_deref().is_none_or(str::is_empty))
        {
            return Err(
                "Non-loopback RESP listeners require both a password and TLS certificates".into(),
            );
        }
        Some(tokio::net::TcpListener::bind((config.resp_host.as_str(), port)).await?)
    } else {
        None
    };
    let resp_address = resp_listener.as_ref().map(|l| l.local_addr()).transpose()?;
    let resp_task = resp::serve(
        resp_listener,
        core.clone(),
        auth.clone(),
        config.clone(),
        rx.clone(),
    );
    let listeners = admin::proto::Listeners {
        http: Some(admin::proto::HttpListener {
            port: address.port() as u32,
            host: config.host.clone(),
            tls: tls.is_some(),
        }),
        grpc: Some(admin::proto::GrpcListener {
            port: grpc_address.port() as u32,
            tls: tls.is_some(),
        }),
        resp: resp_address.map(|address| admin::proto::RespListener {
            port: address.port() as u32,
            host: config.resp_host.clone(),
            tls: config.resp_key.is_some(),
            password: config.resp_password.is_some(),
        }),
    };
    let manager = admin::AdminService::new(
        core.clone(),
        &token,
        auth.clone(),
        backups.clone(),
        listeners,
        stop.clone(),
        activity.clone(),
        config.path.clone(),
    );
    let backup_stop = rx.clone();
    let control_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let control_task = control::serve(
        control_listener,
        auth.clone(),
        manager.clone(),
        token,
        core.now(),
        rx.clone(),
    );
    let admin_server = tonic::transport::Server::builder()
        .trace_fn(request_tracing::grpc)
        .add_service(manager.service());
    let grpc = grpc::DataService::new(core.clone(), auth.clone());
    let mut builder = tonic::transport::Server::builder().trace_fn(request_tracing::grpc);
    if let Some((cert, key)) = tls_pem {
        let identity = tonic::transport::Identity::from_pem(cert, key);
        builder =
            builder.tls_config(tonic::transport::ServerTlsConfig::new().identity(identity))?;
    }
    let grpc_server = builder.add_service(grpc.service());
    let mut grpc_stop = rx.clone();
    let mut admin_stop = rx.clone();
    let mut http_stop = rx;
    let signal = tokio::spawn(async move {
        shutdown.await;
        let _ = stop.send(true);
    });
    let grpc_task = async move {
        grpc_server
            .serve_with_incoming_shutdown(incoming(grpc_listener), async move {
                if !*grpc_stop.borrow() {
                    let _ = grpc_stop.changed().await;
                }
            })
            .await
            .map_err(std::io::Error::other)
    };
    let admin_task = async move {
        admin_server
            .serve_with_incoming_shutdown(incoming(admin_listener), async move {
                if !*admin_stop.borrow() {
                    let _ = admin_stop.changed().await;
                }
            })
            .await
            .map_err(std::io::Error::other)
    };
    let http_shutdown = async move {
        if !*http_stop.borrow() {
            let _ = http_stop.changed().await;
        }
    };

    let app = http::router(
        core.clone(),
        config.metrics_token,
        auth,
        config
            .cors_origins
            .as_deref()
            .unwrap_or("")
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect(),
        activity,
    )
    .into_make_service_with_connect_info::<std::net::SocketAddr>();
    tracing::info!(%address,%grpc_address,%admin_address,?resp_address,protocol=if tls.is_some(){"https"}else{"http"},
        path=%config.path.display(),version=VERSION,"SSDiskDB engine started");
    tracing::info!(
        value_cache_mib = shares.value_cache >> 20,
        block_cache_mib = shares.block_cache >> 20,
        write_buffer_mib = shares.write_buffer >> 20,
        "memory limits (change them with --memory)"
    );
    if tls.is_none() && !address.ip().is_loopback() {
        tracing::warn!(
            "HTTP and gRPC are open to the network without TLS: API keys and data can be read on the way. Set --tls-key and --tls-cert, or put an HTTPS proxy in front"
        );
    }
    let http_task = async move {
        if let Some(tls) = tls {
            let handle = axum_server::Handle::new();
            let control = handle.clone();
            let signal = tokio::spawn(async move {
                http_shutdown.await;
                control.graceful_shutdown(Some(std::time::Duration::from_secs(10)));
            });
            let result = axum_server::from_tcp_rustls(listener.into_std()?, tls)
                .map(|tls| tls.acceptor(axum_server::accept::NoDelayAcceptor::new()))
                .handle(handle)
                .serve(app)
                .await;
            signal.abort();
            result
        } else {
            use axum::serve::ListenerExt;
            let listener = listener.tap_io(|stream| {
                let _ = stream.set_nodelay(true);
            });
            axum::serve(listener, app)
                .with_graceful_shutdown(http_shutdown)
                .await
        }
    };
    let backup_task = async {
        backups
            .manager
            .run(backup_stop)
            .await
            .map_err(std::io::Error::other)
    };
    let result = tokio::try_join!(
        http_task,
        grpc_task,
        admin_task,
        backup_task,
        control_task,
        resp_task,
        registry_task
    );
    signal.abort();
    sweeper.stop().await;

    drop(core);
    tracing::info!("SSDiskDB engine stopped");
    result?;
    Ok(())
}
/// The connections of a gRPC listener. `TCP_NODELAY`: an answer is sent at once instead of
/// waiting for the client to acknowledge the one before.
fn incoming(
    listener: tokio::net::TcpListener,
) -> impl tokio_stream::Stream<Item = std::io::Result<tokio::net::TcpStream>> {
    use tokio_stream::StreamExt;
    tokio_stream::wrappers::TcpListenerStream::new(listener).map(|stream| {
        stream.inspect(|stream| {
            let _ = stream.set_nodelay(true);
        })
    })
}
/// Wait for operating-system termination signals.
pub async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("SIGTERM handler");
        tokio::select! {_ = tokio::signal::ctrl_c()=>{},_ = term.recv()=>{}}
    }
    #[cfg(windows)]
    {
        let mut stop = tokio::signal::windows::ctrl_break().expect("Ctrl-Break handler");
        tokio::select! {_ = tokio::signal::ctrl_c()=>{},_ = stop.recv()=>{}}
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let config = config::Config {
            path: dir.path().into(),
            port: 0,
            grpc_port: 0,
            admin_port: 0,
            ..Default::default()
        };
        run(config.clone(), async {}).await.unwrap();
        run(config, async {}).await.unwrap();
    }
    #[test]
    fn precedence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.toml");
        std::fs::write(&path, "port=9000\ndurability='sync'").unwrap();
        let env = [("SSDISKDB_PORT".into(), "9001".into())].into();
        let c = config::Config::load(
            [
                "--config".into(),
                path.to_string_lossy().into(),
                "--port".into(),
                "9002".into(),
            ],
            env,
        )
        .unwrap();
        assert_eq!(c.port, 9002);
        assert!(c.core_options().sync);
    }
    #[test]
    fn bad_numbers_name_the_flag() {
        for bad in ["-5", "lots", "1.5"] {
            let err = config::Config::load(["--cache".into(), bad.into()], Default::default())
                .err()
                .expect("refused")
                .to_string();
            assert!(err.contains("--cache"), "{bad}: {err}");
        }
        let env = [("SSDISKDB_CACHE_ENTRIES".into(), "lots".into())].into();
        let err = config::Config::load(Vec::<String>::new(), env)
            .err()
            .expect("refused")
            .to_string();
        assert!(err.contains("SSDISKDB_CACHE_ENTRIES"), "{err}");
        let ok = config::Config::load(
            ["--cache".into(), "100".into(), "--port".into(), "0".into()],
            Default::default(),
        )
        .unwrap();
        assert_eq!(ok.cache, Some(100));
    }
    #[test]
    fn memory_settings() {
        let load = |args: &[&str]| {
            config::Config::load(args.iter().map(|s| s.to_string()), Default::default()).unwrap()
        };
        // Automatic: on, and inside the largest budget.
        let auto = load(&[]).shares();
        assert!(auto.value_cache > 0);
        assert!(auto.value_cache + auto.block_cache + 2 * auto.write_buffer <= memory::MOST);
        let c = load(&["--memory", "67108864"]);
        assert_eq!(c.shares(), memory::divide(64 << 20));
        assert_eq!(c.core_options().cache.unwrap().max_bytes, 32 << 20);
        assert_eq!(c.level_options().write_buffer_size, 4 << 20);
        // A setting given by hand wins over its share.
        let c = load(&["--cache", "0", "--write-buffer-size", "8388608"]);
        assert!(c.core_options().cache.is_none());
        assert_eq!(c.level_options().write_buffer_size, 8 << 20);
        let c = load(&[
            "--block-cache-size",
            "1048576",
            "--cache-max-bytes",
            "2097152",
        ]);
        assert_eq!(c.shares().block_cache, 1 << 20);
        assert_eq!(c.core_options().cache.unwrap().max_bytes, 2 << 20);
    }
    #[test]
    fn bloom_filters_are_on_unless_turned_off() {
        let load = |args: &[&str]| {
            config::Config::load(args.iter().map(|s| s.to_string()), Default::default())
                .map(|c| c.level_options().bloom_bits_per_key)
        };
        assert_eq!(load(&[]).unwrap(), 10);
        assert_eq!(load(&["--bloom-bits-per-key", "0"]).unwrap(), 0);
        assert!(load(&["--bloom-bits-per-key", "-1"]).is_err());
    }
    /// Step 14.15: other machines can connect only when the owner says so.
    #[test]
    fn listens_on_this_computer_unless_told_otherwise() {
        let load = |args: &[&str], env: &[(&str, &str)]| {
            config::Config::load(
                args.iter().map(|s| s.to_string()),
                env.iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
            )
            .unwrap()
            .host
        };
        assert_eq!(load(&[], &[]), "127.0.0.1");
        assert_eq!(load(&["--host", "0.0.0.0"], &[]), "0.0.0.0");
        assert_eq!(load(&[], &[("SSDISKDB_HOST", "0.0.0.0")]), "0.0.0.0");
    }
    /// Step 18.10: a 0.5 folder has no filters; the defaults must read it, compact it (which
    /// adds them) and leave it readable for 0.5, which opens it without filters.
    #[test]
    fn folder_of_0_5_opens_with_the_defaults() {
        use ssdb_storage::{Direction, KeyRange, LevelStorage, Storage, StorageSnapshot};
        let from = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../conformance/corpus/v0.5-full");
        let folder = std::env::temp_dir().join(format!("ssdb-defaults-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir(&folder).unwrap();
        for file in std::fs::read_dir(from).unwrap() {
            let file = file.unwrap();
            std::fs::copy(file.path(), folder.join(file.file_name())).unwrap();
        }
        let defaults = config::Config::default().level_options();
        let without = ssdb_storage::leveldb::Options {
            bloom_bits_per_key: 0,
            ..defaults.clone()
        };
        let mut seen = Vec::new();
        for options in [&without, &defaults, &without] {
            let db = LevelStorage::open(&folder, options).unwrap();
            let all = db
                .snapshot()
                .scan(&KeyRange::all(), Direction::Forward, None)
                .unwrap();
            assert!(!all.is_empty());
            for (key, value) in &all {
                assert_eq!(db.get(key).unwrap().as_ref(), Some(value));
            }
            db.compact(&KeyRange::all()).unwrap();
            seen.push(all);
        }
        assert!(seen[0] == seen[1] && seen[1] == seen[2]);
        // On Windows, whoami and icacls (started by other tests through admin::token_file) inherit
        // LevelDB's open LOG file and keep it in use until they exit.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while let Err(error) = std::fs::remove_dir_all(&folder) {
            assert!(std::time::Instant::now() < deadline, "{error}");
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
}
