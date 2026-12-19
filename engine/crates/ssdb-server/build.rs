//! Generate the frozen protobuf service bindings.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let root =
        std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?).join("../../../proto");
    let proto = root.join("ssdiskdb/v1/data.proto");
    let admin = root.join("ssdiskdb/v1/admin.proto");
    println!("cargo:rerun-if-changed={}", admin.display());
    println!("cargo:rerun-if-changed={}", proto.display());
    // This build script has one thread and configures only its child compiler.
    unsafe {
        std::env::set_var("PROTOC", protoc_bin_vendored::protoc_bin_path()?);
    }
    tonic_build::configure().compile_protos(&[proto, admin], &[root])?;
    Ok(())
}
