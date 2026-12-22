//! `cargo run -p ssdiskdb-codegen` writes `src/pb.rs`; with `-- --check` it
//! exits with 1 if that file is out of date.
use std::{error::Error, fs, path::Path};

fn main() -> Result<(), Box<dyn Error>> {
    let sdk = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let proto = sdk.join("../proto");
    let output = sdk.join("src/pb.rs");
    let folder = tempfile::tempdir()?;
    // This program has one thread; only the protoc it starts reads the variable.
    unsafe { std::env::set_var("PROTOC", protoc_bin_vendored::protoc_bin_path()?) };
    tonic_prost_build::configure()
        .out_dir(folder.path())
        // The server half is for this crate's own tests, which implement a few of its methods.
        .generate_default_stubs(true)
        .server_mod_attribute("ssdiskdb.v1", "#[cfg(test)]")
        .compile_protos(&[proto.join("ssdiskdb/v1/data.proto")], &[proto])?;
    let generated = fs::read_to_string(folder.path().join("ssdiskdb.v1.rs"))?;
    if std::env::args().any(|argument| argument == "--check") {
        let current = fs::read_to_string(&output).unwrap_or_default();
        if current.replace("\r\n", "\n") != generated {
            return Err("src/pb.rs is out of date: run cargo run -p ssdiskdb-codegen".into());
        }
        println!("src/pb.rs is up to date");
    } else {
        fs::write(&output, generated)?;
        println!("wrote src/pb.rs");
    }
    Ok(())
}
