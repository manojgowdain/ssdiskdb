//! SSDiskDB server startup and shutdown.
use ssdb_core::core::Core;
use ssdb_storage::LevelStorage;
use std::sync::Arc;

pub mod auth;
pub mod catalog;
/// Server configuration.
pub mod config;
pub mod scope;
/// Engine version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Open the engine, start the expiry worker, and release storage on shutdown.
pub async fn run(
    config: config::Config,
    shutdown: impl Future<Output = ()>,
) -> Result<(), Box<dyn std::error::Error>> {
    let core = Arc::new(
        Core::<LevelStorage>::open_level(&config.path, config.core_options(), Default::default())
            .await?,
    );
    let auth = auth::AuthStore::open(&config.path).map_err(|e| e.to_string())?;
    let sweeper = core.start_sweeper(1000, ssdb_core::core::DEFAULT_SWEEP_BATCH);
    tracing::info!(path=%config.path.display(),version=VERSION,"SSDiskDB engine started");
    shutdown.await;
    sweeper.stop().await;
    drop(auth);
    drop(core);
    tracing::info!("SSDiskDB engine stopped");
    Ok(())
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
}
