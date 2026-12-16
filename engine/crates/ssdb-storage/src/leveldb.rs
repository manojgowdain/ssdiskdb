//! Safe wrapper over the LevelDB C API (`ssdb-leveldb-sys`).
//!
//! [`Db`] owns one open database folder. It is `Send + Sync`: LevelDB allows concurrent use
//! of one handle from many threads. It is handed out as `Arc<Db>` so that iterators and
//! snapshots (later steps) can hold it and never outlive it. [`WriteBatch`] groups writes
//! that [`Db::write`] applies atomically. Every error message LevelDB
//! returns through `errptr` is copied into an [`Error`] and freed with `leveldb_free`.

use std::ffi::{CStr, CString};
use std::fmt;
use std::os::raw::c_char;
use std::path::Path;
use std::ptr::{self, NonNull};
use std::sync::Arc;

use ssdb_leveldb_sys as sys;

/// A LevelDB error: the message LevelDB returned, such as
/// `IO error: LOCK: ...` or `Invalid argument: ...: does not exist (create_if_missing is false)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    message: String,
}

impl Error {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    /// LevelDB's message.
    pub fn message(&self) -> &str {
        &self.message
    }

    /// The folder is already open, in this process or another one (LevelDB's `LOCK` file).
    pub fn is_lock_conflict(&self) -> bool {
        let m = self.message.to_ascii_lowercase();
        m.contains("lock")
    }

    /// The folder does not exist and `create_if_missing` was off.
    pub fn is_not_found(&self) -> bool {
        self.message.contains("does not exist")
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "leveldb: {}", self.message)
    }
}

impl std::error::Error for Error {}

/// Result of a LevelDB call.
pub type Result<T> = std::result::Result<T, Error>;

/// Turns a set `errptr` into an [`Error`] and frees LevelDB's copy.
fn check(err: *mut c_char) -> Result<()> {
    if err.is_null() {
        return Ok(());
    }
    // SAFETY: LevelDB sets errptr to a NUL-terminated string allocated with malloc.
    let message = unsafe { CStr::from_ptr(err) }
        .to_string_lossy()
        .into_owned();
    // SAFETY: the message came from LevelDB and is freed exactly once.
    unsafe { sys::leveldb_free(err.cast()) };
    Err(Error::new(message))
}

/// Open options. The defaults are those of the `level` package that 0.5 uses, so a folder
/// behaves the same under 1.0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Options {
    /// Create the folder when it is missing (default true).
    pub create_if_missing: bool,
    /// Fail when the folder already holds a database (default false).
    pub error_if_exists: bool,
    /// Stop at the first sign of corruption (default false).
    pub paranoid_checks: bool,
    /// Snappy compression for new table blocks (default true). Reading snappy blocks works
    /// either way.
    pub compression: bool,
    /// LRU block cache, in bytes (default 8 MiB). 0 uses LevelDB's own small cache.
    pub block_cache_size: usize,
    /// Memtable size before it is written out (default 4 MiB).
    pub write_buffer_size: usize,
    /// Uncompressed table block size (default 4 KiB).
    pub block_size: usize,
    /// Files LevelDB may keep open (default 1000).
    pub max_open_files: i32,
    /// Table file size (default 2 MiB).
    pub max_file_size: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            create_if_missing: true,
            error_if_exists: false,
            paranoid_checks: false,
            compression: true,
            block_cache_size: 8 << 20,
            write_buffer_size: 4 << 20,
            block_size: 4 << 10,
            max_open_files: 1000,
            max_file_size: 2 << 20,
        }
    }
}

/// An open LevelDB database. Closed when the last `Arc<Db>` is dropped.
pub struct Db {
    db: NonNull<sys::leveldb_t>,
    /// The block cache; LevelDB uses it until the database is closed.
    cache: Option<NonNull<sys::leveldb_cache_t>>,
    read: NonNull<sys::leveldb_readoptions_t>,
    write: NonNull<sys::leveldb_writeoptions_t>,
    write_sync: NonNull<sys::leveldb_writeoptions_t>,
}

// SAFETY: LevelDB's `DB` is safe for concurrent use from many threads without external
// locking, and the option objects held here are only read after construction.
unsafe impl Send for Db {}
// SAFETY: as above.
unsafe impl Sync for Db {}

fn nonnull<T>(p: *mut T, what: &str) -> NonNull<T> {
    NonNull::new(p).unwrap_or_else(|| panic!("leveldb: {what} returned null (out of memory)"))
}

impl Db {
    /// Opens (or, with `create_if_missing`, creates) the database in `path`.
    ///
    /// Fails when the folder is missing and `create_if_missing` is off, when another handle
    /// (in this process or another one) has it open, or when the files are unreadable.
    pub fn open(path: &Path, options: &Options) -> Result<Arc<Db>> {
        let name = path
            .to_str()
            .ok_or_else(|| Error::new(format!("path is not valid UTF-8: {}", path.display())))?;
        let name = CString::new(name).map_err(|_| Error::new("path contains a NUL byte"))?;

        // SAFETY: plain constructors and setters on objects created here; every object is
        // either stored in the returned Db (and freed in Drop) or freed before returning.
        unsafe {
            let opts = nonnull(sys::leveldb_options_create(), "leveldb_options_create");
            let o = opts.as_ptr();
            sys::leveldb_options_set_create_if_missing(o, options.create_if_missing.into());
            sys::leveldb_options_set_error_if_exists(o, options.error_if_exists.into());
            sys::leveldb_options_set_paranoid_checks(o, options.paranoid_checks.into());
            sys::leveldb_options_set_compression(
                o,
                if options.compression {
                    sys::LEVELDB_SNAPPY_COMPRESSION
                } else {
                    sys::LEVELDB_NO_COMPRESSION
                },
            );
            sys::leveldb_options_set_write_buffer_size(o, options.write_buffer_size);
            sys::leveldb_options_set_block_size(o, options.block_size);
            sys::leveldb_options_set_max_open_files(o, options.max_open_files);
            sys::leveldb_options_set_max_file_size(o, options.max_file_size);
            let cache = (options.block_cache_size > 0).then(|| {
                nonnull(
                    sys::leveldb_cache_create_lru(options.block_cache_size),
                    "leveldb_cache_create_lru",
                )
            });
            if let Some(c) = cache {
                sys::leveldb_options_set_cache(o, c.as_ptr());
            }

            let mut err: *mut c_char = ptr::null_mut();
            let db = sys::leveldb_open(o, name.as_ptr(), &mut err);
            // LevelDB copies what it needs from the options at open; the cache must live on.
            sys::leveldb_options_destroy(o);
            if let Err(e) = check(err) {
                if let Some(c) = cache {
                    sys::leveldb_cache_destroy(c.as_ptr());
                }
                return Err(e);
            }
            let db = nonnull(db, "leveldb_open");

            let read = nonnull(
                sys::leveldb_readoptions_create(),
                "leveldb_readoptions_create",
            );
            let write = nonnull(
                sys::leveldb_writeoptions_create(),
                "leveldb_writeoptions_create",
            );
            let write_sync = nonnull(
                sys::leveldb_writeoptions_create(),
                "leveldb_writeoptions_create",
            );
            sys::leveldb_writeoptions_set_sync(write_sync.as_ptr(), 1);
            Ok(Arc::new(Db {
                db,
                cache,
                read,
                write,
                write_sync,
            }))
        }
    }

    /// The value stored under `key`, or `None`.
    pub fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        let mut len = 0usize;
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: the handle and options are valid while self lives; key is a valid slice.
        let value = unsafe {
            sys::leveldb_get(
                self.db.as_ptr(),
                self.read.as_ptr(),
                key.as_ptr().cast(),
                key.len(),
                &mut len,
                &mut err,
            )
        };
        check(err)?;
        if value.is_null() {
            return Ok(None);
        }
        // SAFETY: LevelDB returned a malloc'ed buffer of `len` bytes; copy it, then free it once.
        let bytes = unsafe { std::slice::from_raw_parts(value.cast::<u8>(), len) }.to_vec();
        unsafe { sys::leveldb_free(value.cast()) };
        Ok(Some(bytes))
    }

    /// Stores `value` under `key`. With `sync`, the write is on disk (fsync) before this returns.
    pub fn put(&self, key: &[u8], value: &[u8], sync: bool) -> Result<()> {
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: as in get(); both slices are valid for the call.
        unsafe {
            sys::leveldb_put(
                self.db.as_ptr(),
                self.write_options(sync),
                key.as_ptr().cast(),
                key.len(),
                value.as_ptr().cast(),
                value.len(),
                &mut err,
            )
        };
        check(err)
    }

    /// Deletes `key`. Deleting a missing key is not an error.
    pub fn delete(&self, key: &[u8], sync: bool) -> Result<()> {
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: as in get().
        unsafe {
            sys::leveldb_delete(
                self.db.as_ptr(),
                self.write_options(sync),
                key.as_ptr().cast(),
                key.len(),
                &mut err,
            )
        };
        check(err)
    }

    /// Applies every operation of `batch` atomically. With `sync`, the batch is on disk
    /// (fsync) before this returns. The batch is left as it was and can be written again.
    pub fn write(&self, batch: &WriteBatch, sync: bool) -> Result<()> {
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: LevelDB only reads the batch during the call.
        unsafe {
            sys::leveldb_write(
                self.db.as_ptr(),
                self.write_options(sync),
                batch.batch.as_ptr(),
                &mut err,
            )
        };
        check(err)
    }

    fn write_options(&self, sync: bool) -> *const sys::leveldb_writeoptions_t {
        if sync {
            self.write_sync.as_ptr()
        } else {
            self.write.as_ptr()
        }
    }
}

/// A set of puts and deletes applied together by [`Db::write`]: either all of them reach the
/// database or none do. Operations apply in the order they were added.
pub struct WriteBatch {
    batch: NonNull<sys::leveldb_writebatch_t>,
    ops: usize,
}

// SAFETY: a write batch is plain memory owned by this value; it is only changed through
// `&mut self`, so moving it to another thread is fine.
unsafe impl Send for WriteBatch {}

impl WriteBatch {
    /// An empty batch.
    pub fn new() -> Self {
        // SAFETY: plain constructor; freed in Drop.
        let batch = nonnull(
            unsafe { sys::leveldb_writebatch_create() },
            "leveldb_writebatch_create",
        );
        Self { batch, ops: 0 }
    }

    /// Adds "store `value` under `key`".
    pub fn put(&mut self, key: &[u8], value: &[u8]) -> &mut Self {
        // SAFETY: LevelDB copies both slices into the batch.
        unsafe {
            sys::leveldb_writebatch_put(
                self.batch.as_ptr(),
                key.as_ptr().cast(),
                key.len(),
                value.as_ptr().cast(),
                value.len(),
            )
        };
        self.ops += 1;
        self
    }

    /// Adds "delete `key`".
    pub fn delete(&mut self, key: &[u8]) -> &mut Self {
        // SAFETY: LevelDB copies the key into the batch.
        unsafe {
            sys::leveldb_writebatch_delete(self.batch.as_ptr(), key.as_ptr().cast(), key.len())
        };
        self.ops += 1;
        self
    }

    /// Removes every operation.
    pub fn clear(&mut self) {
        // SAFETY: the batch is valid while self lives.
        unsafe { sys::leveldb_writebatch_clear(self.batch.as_ptr()) };
        self.ops = 0;
    }

    /// How many operations were added since creation or the last [`clear`](Self::clear).
    pub fn len(&self) -> usize {
        self.ops
    }

    /// True when the batch has no operations.
    pub fn is_empty(&self) -> bool {
        self.ops == 0
    }
}

impl Default for WriteBatch {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for WriteBatch {
    fn drop(&mut self) {
        // SAFETY: freed exactly once.
        unsafe { sys::leveldb_writebatch_destroy(self.batch.as_ptr()) };
    }
}

impl fmt::Debug for WriteBatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WriteBatch")
            .field("ops", &self.ops)
            .finish()
    }
}

impl Drop for Db {
    fn drop(&mut self) {
        // SAFETY: Drop runs once, after every Arc (and so every user) is gone. Close the
        // database before freeing the cache it uses.
        unsafe {
            sys::leveldb_close(self.db.as_ptr());
            if let Some(c) = self.cache {
                sys::leveldb_cache_destroy(c.as_ptr());
            }
            sys::leveldb_readoptions_destroy(self.read.as_ptr());
            sys::leveldb_writeoptions_destroy(self.write.as_ptr());
            sys::leveldb_writeoptions_destroy(self.write_sync.as_ptr());
        }
    }
}

impl fmt::Debug for Db {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Db").finish_non_exhaustive()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A fresh, not yet existing folder under the system temp dir, removed on drop.
    pub(crate) struct TempDir(pub PathBuf);

    impl TempDir {
        pub(crate) fn new(tag: &str) -> Self {
            static N: AtomicU32 = AtomicU32::new(0);
            let n = N.fetch_add(1, Ordering::Relaxed);
            let p =
                std::env::temp_dir().join(format!("ssdb-storage-{tag}-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            Self(p)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn open_creates_the_folder() {
        let dir = TempDir::new("open");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        assert!(dir.0.join("CURRENT").exists());
        drop(db);
        // Reopening an existing folder works too.
        Db::open(&dir.0, &Options::default()).unwrap();
    }

    #[test]
    fn missing_folder_without_create_if_missing_fails() {
        let dir = TempDir::new("missing");
        let options = Options {
            create_if_missing: false,
            ..Options::default()
        };
        let err = Db::open(&dir.0, &options).unwrap_err();
        assert!(err.is_not_found(), "{err}");
        assert!(!dir.0.join("CURRENT").exists());
    }

    #[test]
    fn error_if_exists_refuses_an_existing_database() {
        let dir = TempDir::new("exists");
        drop(Db::open(&dir.0, &Options::default()).unwrap());
        let options = Options {
            error_if_exists: true,
            ..Options::default()
        };
        let err = Db::open(&dir.0, &options).unwrap_err();
        assert!(err.message().contains("exists"), "{err}");
    }

    #[test]
    fn second_open_hits_the_lock_until_the_first_closes() {
        let dir = TempDir::new("lock");
        let first = Db::open(&dir.0, &Options::default()).unwrap();
        let err = Db::open(&dir.0, &Options::default()).unwrap_err();
        assert!(err.is_lock_conflict(), "{err}");
        drop(first);
        Db::open(&dir.0, &Options::default()).expect("open after the first handle closed");
    }

    #[test]
    fn get_put_delete() {
        let dir = TempDir::new("crud");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        assert_eq!(db.get(b"k").unwrap(), None);
        db.put(b"k", b"v1", false).unwrap();
        assert_eq!(db.get(b"k").unwrap().as_deref(), Some(&b"v1"[..]));
        db.put(b"k", b"v2", true).unwrap();
        assert_eq!(db.get(b"k").unwrap().as_deref(), Some(&b"v2"[..]));
        // Empty values and binary keys are kept exactly.
        db.put(b"\x00\xff", b"", false).unwrap();
        assert_eq!(db.get(b"\x00\xff").unwrap().as_deref(), Some(&b""[..]));
        db.delete(b"k", false).unwrap();
        assert_eq!(db.get(b"k").unwrap(), None);
        db.delete(b"never-existed", true).unwrap();
        drop(db);
        // Writes survive a close.
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        assert_eq!(db.get(b"\x00\xff").unwrap().as_deref(), Some(&b""[..]));
        assert_eq!(db.get(b"k").unwrap(), None);
    }

    #[test]
    fn one_handle_is_shared_by_threads() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<Db>();
        let dir = TempDir::new("threads");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        let threads: Vec<_> = (0..8)
            .map(|t| {
                let db = Arc::clone(&db);
                std::thread::spawn(move || {
                    for i in 0..200 {
                        let key = format!("t{t}:{i}");
                        db.put(key.as_bytes(), key.as_bytes(), false).unwrap();
                        assert_eq!(
                            db.get(key.as_bytes()).unwrap().as_deref(),
                            Some(key.as_bytes())
                        );
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(db.get(b"t7:199").unwrap().as_deref(), Some(&b"t7:199"[..]));
    }
    #[test]
    fn batch_applies_in_order_and_only_when_written() {
        let dir = TempDir::new("batch");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        db.put(b"old", b"x", false).unwrap();
        let mut batch = WriteBatch::new();
        batch
            .put(b"a", b"1")
            .put(b"b", b"2")
            .delete(b"old")
            .put(b"c", b"first")
            .put(b"c", b"second");
        batch.put(b"gone", b"y").delete(b"gone");
        assert_eq!(batch.len(), 7);
        // Nothing is visible until the batch is written.
        assert_eq!(db.get(b"a").unwrap(), None);
        assert!(db.get(b"old").unwrap().is_some());
        db.write(&batch, false).unwrap();
        assert_eq!(db.get(b"a").unwrap().as_deref(), Some(&b"1"[..]));
        assert_eq!(db.get(b"b").unwrap().as_deref(), Some(&b"2"[..]));
        assert_eq!(
            db.get(b"c").unwrap().as_deref(),
            Some(&b"second"[..]),
            "later operations win"
        );
        assert_eq!(db.get(b"old").unwrap(), None);
        assert_eq!(db.get(b"gone").unwrap(), None);
        // A cleared batch writes nothing.
        batch.clear();
        assert!(batch.is_empty());
        batch.put(b"after-clear", b"1");
        batch.clear();
        db.write(&batch, false).unwrap();
        assert_eq!(db.get(b"after-clear").unwrap(), None);
    }

    /// While one thread keeps writing batches that set `a` and `b` to the same counter,
    /// readers looking at a snapshot never see them differ: a batch is all or nothing.
    #[test]
    fn batch_is_all_or_nothing_for_readers() {
        let dir = TempDir::new("atomic");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        db.put(b"a", b"0", false).unwrap();
        db.put(b"b", b"0", false).unwrap();
        let writer = {
            let db = Arc::clone(&db);
            std::thread::spawn(move || {
                let mut batch = WriteBatch::new();
                for i in 1..=2000u32 {
                    let v = i.to_string();
                    batch.clear();
                    batch.put(b"a", v.as_bytes()).put(b"b", v.as_bytes());
                    db.write(&batch, false).unwrap();
                }
            })
        };
        let mut checks = 0;
        while !writer.is_finished() || checks < 10 {
            // SAFETY: raw snapshot for the test only (the safe Snapshot type is step 4.5);
            // released below, before the handle can be dropped.
            unsafe {
                let snap = sys::leveldb_create_snapshot(db.db.as_ptr());
                let ro = sys::leveldb_readoptions_create();
                sys::leveldb_readoptions_set_snapshot(ro, snap);
                let read = |k: &[u8]| {
                    let (mut len, mut err) = (0usize, ptr::null_mut());
                    let v = sys::leveldb_get(
                        db.db.as_ptr(),
                        ro,
                        k.as_ptr().cast(),
                        k.len(),
                        &mut len,
                        &mut err,
                    );
                    check(err).unwrap();
                    let out = std::slice::from_raw_parts(v.cast::<u8>(), len).to_vec();
                    sys::leveldb_free(v.cast());
                    out
                };
                let (a, b) = (read(b"a"), read(b"b"));
                sys::leveldb_readoptions_destroy(ro);
                sys::leveldb_release_snapshot(db.db.as_ptr(), snap);
                assert_eq!(a, b, "a batch was seen half applied");
            }
            checks += 1;
        }
        writer.join().unwrap();
        assert_eq!(db.get(b"a").unwrap().as_deref(), Some(&b"2000"[..]));
    }

    #[test]
    fn sync_writes_reach_the_disk() {
        let dir = TempDir::new("sync");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        let mut batch = WriteBatch::new();
        batch.put(b"synced", b"yes");
        db.write(&batch, true).unwrap();
        db.put(b"synced-put", b"yes", true).unwrap();
        db.delete(b"synced-put", true).unwrap();
        drop(db);
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        assert_eq!(db.get(b"synced").unwrap().as_deref(), Some(&b"yes"[..]));
        assert_eq!(db.get(b"synced-put").unwrap(), None);
    }
}
