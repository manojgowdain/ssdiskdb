//! SSDiskDB engine entry point.
mod offline;
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    ssdb_server::raise_open_file_limit();
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version") {
        println!("ssdiskdb-server {}", ssdb_server::VERSION);
        return Ok(());
    }
    if args.iter().any(|a| a == "--help") {
        println!(
            "ssdiskdb-server [start] [--config <TOML>] [--path <folder>] [--host <address>] [--port <port>] [--grpc-port <port>]\nssdiskdb-server repair --path <folder>\nssdiskdb-server restore --path <folder> <backup> [--mode replace|merge]\nssdiskdb-server migrate-config up|down --path <folder> [--secrets-key-file <file>] [--yes]"
        );
        return Ok(());
    }
    if args.first().is_some_and(|arg| arg == "migrate-config") {
        return migrate_config(&args);
    }
    if args
        .first()
        .is_some_and(|arg| matches!(arg.as_str(), "repair" | "restore"))
    {
        tracing_subscriber::fmt().with_target(false).init();
        return offline::run(args).await;
    }
    let config = ssdb_server::config::Config::load(args, std::env::vars().collect())?;
    let provider = ssdb_server::request_tracing::init()?;
    // Boxed: the main thread has a small stack on Windows.
    let result = Box::pin(ssdb_server::run(config, ssdb_server::shutdown_signal())).await;
    if let Some(provider) = provider {
        match tokio::task::spawn_blocking(move || provider.shutdown()).await {
            Ok(Ok(())) => {}
            Ok(Err(err)) => tracing::warn!(%err, "trace exporter shutdown failed"),
            Err(err) => tracing::warn!(%err, "trace exporter shutdown task failed"),
        }
    }
    result
}

/// `migrate-config up|down --path <folder> [--secrets-key-file <file>] [--yes]`: moves the configuration
/// database between schema v1 (0.5, plaintext API keys) and v2 (hashed keys).
fn migrate_config(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let direction = args.get(1).map(String::as_str);
    let up = match direction {
        Some("up") => true,
        Some("down") => false,
        _ => {
            return Err(
                "Usage: ssdiskdb-server migrate-config up|down --path <folder> [--secrets-key-file <file>] [--yes]".into(),
            );
        }
    };
    let path = args
        .windows(2)
        .find(|pair| pair[0] == "--path")
        .map(|pair| std::path::PathBuf::from(&pair[1]))
        .ok_or("migrate-config needs --path <folder>")?;
    let warning = if up {
        "This stores only a hash of each API key: the keys themselves can no longer be read from the file.\n\
         SSDiskDB 0.5 cannot read the result. `migrate-config down` goes back, but then every server gets a new key."
    } else {
        "Hashed API keys cannot be turned back into the old keys: every server whose key is hashed gets a NEW key,\n\
         printed below once. Update those applications. Afterwards SSDiskDB 0.5 can read the file again."
    };
    if !args.iter().any(|a| a == "--yes") {
        println!("{warning}\nStop the server first, then run the command again with --yes.");
        std::process::exit(2);
    }
    let key_file = args
        .windows(2)
        .find(|pair| pair[0] == "--secrets-key-file")
        .map(|pair| std::path::PathBuf::from(&pair[1]));
    let done = ssdb_server::auth::migrate_with(&path, up, key_file.as_deref())
        .map_err(|e| e.to_string())?;
    if done.backup.is_none() {
        println!(
            "The configuration database is already at schema v{}.",
            done.to
        );
        return Ok(());
    }
    println!(
        "Configuration database: schema v{} -> v{}.",
        done.from, done.to
    );
    if let Some(backup) = &done.backup {
        println!("The previous file is kept as {}.", backup.display());
    }
    if done.secrets_changed {
        println!(
            "{}",
            if up {
                "The object storage secret is now encrypted with the secrets key file."
            } else {
                "The object storage secret is stored in plaintext again."
            }
        );
    }
    for (address, key) in &done.new_keys {
        println!("New API key for {address}: {key}");
    }
    Ok(())
}
