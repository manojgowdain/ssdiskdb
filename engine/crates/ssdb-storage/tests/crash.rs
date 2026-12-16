//! Crash test (step 4.11): a child process writes batches without pause and is killed in
//! the middle; after reopening, every batch is all or nothing, and the batches that survive
//! are exactly the first ones written (LevelDB replays its log in order).
//!
//! The child is this same test binary, started again with `SSDB_CRASH_CHILD=<folder>` and
//! the filter `crash_child`: without the variable, `crash_child` does nothing.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use ssdb_storage::leveldb::Options;
use ssdb_storage::{Batch, Direction, KeyRange, LevelStorage, Storage};

/// Keys per batch: big enough that one batch spans many log blocks.
const KEYS_PER_BATCH: usize = 50;
const VALUE_LEN: usize = 300;

fn batch_key(batch: u64, k: usize) -> Vec<u8> {
    format!("b{batch:08}:{k:03}").into_bytes()
}

fn batch_value(batch: u64) -> Vec<u8> {
    let mut v = batch.to_string().into_bytes();
    v.resize(VALUE_LEN, b'.');
    v
}

/// The child: append batches forever, starting after the last complete one.
#[test]
fn crash_child() {
    let Some(folder) = std::env::var_os("SSDB_CRASH_CHILD") else {
        return;
    };
    let storage = LevelStorage::open(Path::new(&folder), &Options::default()).unwrap();
    let mut next = surviving_batches(&storage);
    // Tell the parent the folder is open (a file: libtest may capture or buffer stdout).
    std::fs::write(started_marker(Path::new(&folder)), next.to_string()).unwrap();
    loop {
        let mut b = Batch::new();
        for k in 0..KEYS_PER_BATCH {
            b.put(batch_key(next, k), batch_value(next));
        }
        // `last` names the newest batch: it must always agree with the batch keys.
        b.put(b"last".to_vec(), next.to_string().into_bytes());
        storage.write(&b, next % 16 == 0).unwrap();
        next += 1;
    }
}

/// Checks that every batch is complete and the batches are 0..n with no gap; returns n.
fn surviving_batches(storage: &LevelStorage) -> u64 {
    let entries = storage
        .iter(&KeyRange::prefix(b"b"), Direction::Forward, None, None)
        .unwrap();
    assert_eq!(
        entries.len() % KEYS_PER_BATCH,
        0,
        "a batch was torn: {} keys",
        entries.len()
    );
    let mut n = 0u64;
    for chunk in entries.chunks(KEYS_PER_BATCH) {
        for (k, (key, value)) in chunk.iter().enumerate() {
            assert_eq!(
                key,
                &batch_key(n, k),
                "batch {n} is incomplete or out of order"
            );
            assert_eq!(
                value,
                &batch_value(n),
                "batch {n} key {k} has a wrong value"
            );
        }
        n += 1;
    }
    let last = storage.get(b"last").unwrap();
    match n {
        0 => assert_eq!(last, None),
        n => assert_eq!(
            last,
            Some((n - 1).to_string().into_bytes()),
            "`last` is not in step"
        ),
    }
    n
}

/// The file the child creates once it has opened the folder.
fn started_marker(folder: &Path) -> PathBuf {
    folder.with_extension("started")
}

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
        let _ = std::fs::remove_file(started_marker(&self.0));
    }
}

#[test]
fn killed_writer_leaves_whole_batches() {
    let dir = TempDir(std::env::temp_dir().join(format!("ssdb-crash-{}", std::process::id())));
    let _ = std::fs::remove_dir_all(&dir.0);
    let exe = std::env::current_exe().unwrap();
    let mut total = 0;
    // Several kills at different moments, each time continuing in the same folder.
    for (round, wait_ms) in [40u64, 150, 5, 300, 90].into_iter().enumerate() {
        let marker = started_marker(&dir.0);
        let _ = std::fs::remove_file(&marker);
        let mut child = Command::new(&exe)
            .args(["crash_child", "--exact", "--nocapture", "--test-threads=1"])
            .env("SSDB_CRASH_CHILD", &dir.0)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        // Wait until the child has opened the folder and started writing.
        let deadline = Instant::now() + Duration::from_secs(60);
        while !marker.exists() {
            if let Some(status) = child.try_wait().unwrap() {
                panic!("child exited before starting: {status}");
            }
            if Instant::now() > deadline {
                child.kill().unwrap();
                panic!("child did not start within 60 s");
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(wait_ms));
        child.kill().unwrap();
        child.wait().unwrap();

        let storage = LevelStorage::open(&dir.0, &Options::default()).unwrap();
        let n = surviving_batches(&storage);
        eprintln!("round {round}: killed after {wait_ms} ms, {n} whole batches");
        assert!(
            n >= total,
            "batches that survived an earlier crash were lost"
        );
        total = n;
    }
    assert!(total > 0, "the child never completed a batch");
}
