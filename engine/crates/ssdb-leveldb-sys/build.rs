//! Builds Snappy and LevelDB from the git submodules next to this file, with CMake, and links
//! them statically.
//!
//! - `snappy/`  google/snappy, pinned tag (see .gitmodules and `git submodule status`)
//! - `leveldb/` google/leveldb at tag 1.23
//!
//! Snappy is not optional: 0.5 data folders are snappy-compressed (plan risk R1), so
//! `HAVE_SNAPPY` is forced on instead of being detected, and LevelDB's other optional
//! libraries (crc32c, tcmalloc) are forced off so a system copy never changes the build.
//! Both build in Release whatever the Cargo profile: a debug MSVC runtime would not mix
//! with Rust's.
//!
//! CMake comes from `$CMAKE`, then `cmake` on PATH, then (Windows) the copy that ships with
//! Visual Studio or its Build Tools.

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let here = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let snappy_src = here.join("snappy");
    let leveldb_src = here.join("leveldb");
    for (src, name) in [(&snappy_src, "snappy"), (&leveldb_src, "leveldb")] {
        if !src.join("CMakeLists.txt").exists() {
            panic!(
                "{name} source is missing at {}. Run: git submodule update --init engine/crates/ssdb-leveldb-sys/{name}",
                src.display()
            );
        }
        println!("cargo:rerun-if-changed={}", src.display());
    }
    println!("cargo:rerun-if-env-changed=CMAKE");

    if env::var_os("CMAKE").is_none() && !on_path("cmake") {
        if let Some(cmake) = visual_studio_cmake() {
            // The cmake crate reads $CMAKE.
            unsafe { env::set_var("CMAKE", &cmake) };
        }
    }

    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    // Each library gets its own build and install folder.
    let snappy = cmake::Config::new(&snappy_src)
        .out_dir(out.join("snappy"))
        .profile("Release")
        .define("SNAPPY_BUILD_TESTS", "OFF")
        .define("SNAPPY_BUILD_BENCHMARKS", "OFF")
        .define("SNAPPY_INSTALL", "ON")
        .define("BUILD_SHARED_LIBS", "OFF")
        .build();
    let snappy_include = snappy.join("include");

    // Forward slashes: CMake reads a backslash in a flag string as an escape.
    let slashes = |p: &Path| p.display().to_string().replace('\\', "/");
    let include_flag = format!("-I{}", slashes(&snappy_include));
    // LevelDB's own tool (leveldbutil) links "snappy" by name: tell its linker where it is.
    let snappy_lib = snappy.join("lib");
    let link_flag = if env::var("TARGET").unwrap_or_default().contains("msvc") {
        format!("/LIBPATH:{}", slashes(&snappy_lib))
    } else {
        format!("-L{}", slashes(&snappy_lib))
    };
    let leveldb = cmake::Config::new(&leveldb_src)
        .out_dir(out.join("leveldb"))
        .profile("Release")
        .define("LEVELDB_BUILD_TESTS", "OFF")
        .define("LEVELDB_BUILD_BENCHMARKS", "OFF")
        .define("LEVELDB_INSTALL", "ON")
        .define("BUILD_SHARED_LIBS", "OFF")
        // Preset cache values skip LevelDB's check_library_exists() probes.
        .define("HAVE_SNAPPY", "1")
        .define("HAVE_CRC32C", "0")
        .define("HAVE_TCMALLOC", "0")
        // LevelDB includes <snappy.h>; the static snappy library is linked below.
        .cxxflag(&include_flag)
        .define("CMAKE_EXE_LINKER_FLAGS", &link_flag)
        .build();

    for lib_dir in [
        leveldb.join("lib"),
        leveldb.join("lib64"),
        snappy.join("lib"),
        snappy.join("lib64"),
    ] {
        if lib_dir.exists() {
            println!("cargo:rustc-link-search=native={}", lib_dir.display());
        }
    }
    // Order matters for static linking: leveldb uses snappy.
    println!("cargo:rustc-link-lib=static=leveldb");
    println!("cargo:rustc-link-lib=static=snappy");
    let target = env::var("TARGET").unwrap_or_default();
    if target.contains("apple") || target.contains("freebsd") {
        println!("cargo:rustc-link-lib=c++");
    } else if !target.contains("msvc") {
        println!("cargo:rustc-link-lib=stdc++");
    }

    // For crates that depend on this one (DEP_LEVELDB_INCLUDE).
    println!("cargo:include={}", leveldb.join("include").display());
}

fn on_path(program: &str) -> bool {
    Command::new(program)
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success())
}

/// The CMake bundled with Visual Studio or its Build Tools, found with vswhere.
fn visual_studio_cmake() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let program_files = env::var_os("ProgramFiles(x86)").or_else(|| env::var_os("ProgramFiles"))?;
    let vswhere = Path::new(&program_files).join("Microsoft Visual Studio/Installer/vswhere.exe");
    let out = Command::new(vswhere)
        .args([
            "-latest",
            "-products",
            "*",
            "-find",
            "Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe",
        ])
        .output()
        .ok()?;
    let found = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    let path = PathBuf::from(found);
    path.exists().then_some(path)
}
