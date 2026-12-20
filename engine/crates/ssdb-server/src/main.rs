//! SSDiskDB engine entry point.
mod offline;
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version") {
        println!("ssdiskdb-server {}", ssdb_server::VERSION);
        return Ok(());
    }
    if args.iter().any(|a| a == "--help") {
        println!(
            "ssdiskdb-server [start] [--config <TOML>] [--path <folder>] [--host <address>] [--port <port>] [--grpc-port <port>]\nssdiskdb-server repair --path <folder>\nssdiskdb-server restore --path <folder> <backup> [--mode replace|merge]"
        );
        return Ok(());
    }
    tracing_subscriber::fmt().with_target(false).init();
    if args
        .first()
        .is_some_and(|arg| matches!(arg.as_str(), "repair" | "restore"))
    {
        return offline::run(args).await;
    }
    let config = ssdb_server::config::Config::load(args, std::env::vars().collect())?;
    ssdb_server::run(config, ssdb_server::shutdown_signal()).await
}
