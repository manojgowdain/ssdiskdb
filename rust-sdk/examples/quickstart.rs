//! SSDISKDB_URL=ssdiskdb://<api-key>@localhost:8972/<server-id> cargo run --example quickstart
use ssdiskdb::{Client, SetOptions};
use std::{error::Error, time::Duration};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let db = Client::connect(&std::env::var("SSDISKDB_URL")?).await?;
    println!("connected to SSDiskDB {}", db.server_version().unwrap_or("before 1.0"));

    let minute = SetOptions::new().ttl(Duration::from_secs(60));
    db.set_with("example:greeting", "hello", minute).await?;
    println!("{:?}, expires: {:?}", db.get("example:greeting").await?, db.ttl("example:greeting").await?);
    println!("visit number {}", db.incr("example:visits").await?);
    Ok(())
}
