//! `ssdb-compat`: compatibility tools for SSDiskDB 0.x folders.
//!
//! ```text
//! ssdb-compat dump <folder>    print every record as key-hex<TAB>value-hex, sorted
//! ```

use std::io::Write;
use std::path::Path;
use std::process::ExitCode;

const USAGE: &str = "usage: ssdb-compat dump <folder>";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["dump", folder] => match ssdb_compat::dump_folder(Path::new(folder)) {
            Ok(text) => {
                let mut out = std::io::stdout().lock();
                if out
                    .write_all(text.as_bytes())
                    .and_then(|()| out.flush())
                    .is_err()
                {
                    return ExitCode::FAILURE;
                }
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("ssdb-compat: {e}");
                ExitCode::FAILURE
            }
        },
        ["--version"] => {
            println!("ssdb-compat {}", ssdb_compat::VERSION);
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
