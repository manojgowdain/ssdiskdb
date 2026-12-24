//! FFI bindings to Google LevelDB 1.23, built from source with Snappy compression (see
//! `build.rs`).
//!
//! Raw `extern "C"` declarations from `leveldb/c.h`, for the functions the engine uses. Every
//! call is `unsafe`; the safe wrapper is in `ssdb-storage` (later steps of Phase 4). Rules
//! from `c.h` that callers must follow:
//!
//! - A function with `errptr` sets `*errptr` to a `malloc`ed message on failure. `*errptr`
//!   must be null (or a previous message, which LevelDB frees) before the call, and the
//!   caller frees a set message with [`leveldb_free`].
//! - Values from [`leveldb_get`] and [`leveldb_property_value`] are `malloc`ed too: free them
//!   with [`leveldb_free`]. Keys and values from an iterator point into the iterator and are
//!   valid only until it moves.
//! - `uint8_t` flags are 0 or 1; lengths are `size_t`.
#![allow(non_camel_case_types)]

use std::os::raw::{c_char, c_int, c_void};

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Declares opaque C types: only ever used behind a pointer.
macro_rules! opaque {
    ($($name:ident),* $(,)?) => {
        $(
            #[doc = concat!("Opaque LevelDB `", stringify!($name), "`.")]
            #[repr(C)]
            pub struct $name {
                _private: [u8; 0],
                _not_send_sync: core::marker::PhantomData<(*mut u8, core::marker::PhantomPinned)>,
            }
        )*
    };
}

opaque!(
    leveldb_t,
    leveldb_cache_t,
    leveldb_filterpolicy_t,
    leveldb_iterator_t,
    leveldb_options_t,
    leveldb_readoptions_t,
    leveldb_snapshot_t,
    leveldb_writebatch_t,
    leveldb_writeoptions_t,
);

/// `leveldb_options_set_compression`: no compression.
pub const LEVELDB_NO_COMPRESSION: c_int = 0;
/// `leveldb_options_set_compression`: Snappy (the default, and what 0.5 folders use).
pub const LEVELDB_SNAPPY_COMPRESSION: c_int = 1;

unsafe extern "C" {
    // --- database ----------------------------------------------------------------------
    /// Opens the database at `name` (a NUL-terminated path).
    pub fn leveldb_open(
        options: *const leveldb_options_t,
        name: *const c_char,
        errptr: *mut *mut c_char,
    ) -> *mut leveldb_t;
    /// Closes the database and frees the handle.
    pub fn leveldb_close(db: *mut leveldb_t);
    /// Stores `key` → `val`.
    pub fn leveldb_put(
        db: *mut leveldb_t,
        options: *const leveldb_writeoptions_t,
        key: *const c_char,
        keylen: usize,
        val: *const c_char,
        vallen: usize,
        errptr: *mut *mut c_char,
    );
    /// Deletes `key` (no error when it is absent).
    pub fn leveldb_delete(
        db: *mut leveldb_t,
        options: *const leveldb_writeoptions_t,
        key: *const c_char,
        keylen: usize,
        errptr: *mut *mut c_char,
    );
    /// Applies a batch atomically.
    pub fn leveldb_write(
        db: *mut leveldb_t,
        options: *const leveldb_writeoptions_t,
        batch: *mut leveldb_writebatch_t,
        errptr: *mut *mut c_char,
    );
    /// Returns a `malloc`ed copy of the value and its length, or null when absent.
    pub fn leveldb_get(
        db: *mut leveldb_t,
        options: *const leveldb_readoptions_t,
        key: *const c_char,
        keylen: usize,
        vallen: *mut usize,
        errptr: *mut *mut c_char,
    ) -> *mut c_char;
    /// Creates an iterator; destroy it with [`leveldb_iter_destroy`] before closing the database.
    pub fn leveldb_create_iterator(
        db: *mut leveldb_t,
        options: *const leveldb_readoptions_t,
    ) -> *mut leveldb_iterator_t;
    /// Takes a snapshot; release it with [`leveldb_release_snapshot`].
    pub fn leveldb_create_snapshot(db: *mut leveldb_t) -> *const leveldb_snapshot_t;
    /// Releases a snapshot.
    pub fn leveldb_release_snapshot(db: *mut leveldb_t, snapshot: *const leveldb_snapshot_t);
    /// Returns a `malloc`ed NUL-terminated property value (e.g. `leveldb.stats`), or null.
    pub fn leveldb_property_value(db: *mut leveldb_t, propname: *const c_char) -> *mut c_char;
    /// Compacts the key range (null pointers mean the start or end of the database).
    pub fn leveldb_compact_range(
        db: *mut leveldb_t,
        start_key: *const c_char,
        start_key_len: usize,
        limit_key: *const c_char,
        limit_key_len: usize,
    );

    // --- management --------------------------------------------------------------------
    /// Deletes the database at `name`.
    pub fn leveldb_destroy_db(
        options: *const leveldb_options_t,
        name: *const c_char,
        errptr: *mut *mut c_char,
    );
    /// Tries to recover as much data as possible from a corrupted database.
    pub fn leveldb_repair_db(
        options: *const leveldb_options_t,
        name: *const c_char,
        errptr: *mut *mut c_char,
    );

    // --- iterator ----------------------------------------------------------------------
    /// Frees an iterator.
    pub fn leveldb_iter_destroy(iter: *mut leveldb_iterator_t);
    /// 1 when the iterator is on an entry.
    pub fn leveldb_iter_valid(iter: *const leveldb_iterator_t) -> u8;
    /// Moves to the first entry.
    pub fn leveldb_iter_seek_to_first(iter: *mut leveldb_iterator_t);
    /// Moves to the last entry.
    pub fn leveldb_iter_seek_to_last(iter: *mut leveldb_iterator_t);
    /// Moves to the first entry with a key ≥ `k`.
    pub fn leveldb_iter_seek(iter: *mut leveldb_iterator_t, k: *const c_char, klen: usize);
    /// Moves to the next entry.
    pub fn leveldb_iter_next(iter: *mut leveldb_iterator_t);
    /// Moves to the previous entry.
    pub fn leveldb_iter_prev(iter: *mut leveldb_iterator_t);
    /// The current key (valid until the iterator moves).
    pub fn leveldb_iter_key(iter: *const leveldb_iterator_t, klen: *mut usize) -> *const c_char;
    /// The current value (valid until the iterator moves).
    pub fn leveldb_iter_value(iter: *const leveldb_iterator_t, vlen: *mut usize) -> *const c_char;
    /// Sets `*errptr` when the iterator hit an error.
    pub fn leveldb_iter_get_error(iter: *const leveldb_iterator_t, errptr: *mut *mut c_char);

    // --- write batch -------------------------------------------------------------------
    /// Creates an empty batch.
    pub fn leveldb_writebatch_create() -> *mut leveldb_writebatch_t;
    /// Frees a batch.
    pub fn leveldb_writebatch_destroy(batch: *mut leveldb_writebatch_t);
    /// Removes every operation from a batch.
    pub fn leveldb_writebatch_clear(batch: *mut leveldb_writebatch_t);
    /// Adds a put.
    pub fn leveldb_writebatch_put(
        batch: *mut leveldb_writebatch_t,
        key: *const c_char,
        klen: usize,
        val: *const c_char,
        vlen: usize,
    );
    /// Adds a delete.
    pub fn leveldb_writebatch_delete(
        batch: *mut leveldb_writebatch_t,
        key: *const c_char,
        klen: usize,
    );

    // --- options -----------------------------------------------------------------------
    /// Creates options with LevelDB's defaults.
    pub fn leveldb_options_create() -> *mut leveldb_options_t;
    /// Frees options.
    pub fn leveldb_options_destroy(options: *mut leveldb_options_t);
    /// Create the database when it is missing.
    pub fn leveldb_options_set_create_if_missing(options: *mut leveldb_options_t, v: u8);
    /// Fail when the database already exists.
    pub fn leveldb_options_set_error_if_exists(options: *mut leveldb_options_t, v: u8);
    /// Check data aggressively and stop at the first corruption.
    pub fn leveldb_options_set_paranoid_checks(options: *mut leveldb_options_t, v: u8);
    /// Memtable size before it is written to a table file.
    pub fn leveldb_options_set_write_buffer_size(options: *mut leveldb_options_t, size: usize);
    /// How many files LevelDB may keep open.
    pub fn leveldb_options_set_max_open_files(options: *mut leveldb_options_t, n: c_int);
    /// Creates the built-in Bloom filter policy.
    pub fn leveldb_filterpolicy_create_bloom(bits_per_key: c_int) -> *mut leveldb_filterpolicy_t;
    /// Releases the policy after closing its database.
    pub fn leveldb_filterpolicy_destroy(policy: *mut leveldb_filterpolicy_t);
    /// Borrow a filter policy for the database lifetime.
    pub fn leveldb_options_set_filter_policy(
        options: *mut leveldb_options_t,
        policy: *mut leveldb_filterpolicy_t,
    );
    /// The block cache (owned by the caller; it must outlive the database).
    pub fn leveldb_options_set_cache(options: *mut leveldb_options_t, cache: *mut leveldb_cache_t);
    /// Uncompressed size of a table block.
    pub fn leveldb_options_set_block_size(options: *mut leveldb_options_t, size: usize);
    /// Size at which a table file is closed and a new one started.
    pub fn leveldb_options_set_max_file_size(options: *mut leveldb_options_t, size: usize);
    /// [`LEVELDB_NO_COMPRESSION`] or [`LEVELDB_SNAPPY_COMPRESSION`].
    pub fn leveldb_options_set_compression(options: *mut leveldb_options_t, kind: c_int);

    // --- read and write options ----------------------------------------------------------
    /// Creates read options (checksums off, fill cache on, no snapshot).
    pub fn leveldb_readoptions_create() -> *mut leveldb_readoptions_t;
    /// Frees read options.
    pub fn leveldb_readoptions_destroy(options: *mut leveldb_readoptions_t);
    /// Verify block checksums on read.
    pub fn leveldb_readoptions_set_verify_checksums(options: *mut leveldb_readoptions_t, v: u8);
    /// Keep blocks read by this call in the cache.
    pub fn leveldb_readoptions_set_fill_cache(options: *mut leveldb_readoptions_t, v: u8);
    /// Read from this snapshot (null: the current state).
    pub fn leveldb_readoptions_set_snapshot(
        options: *mut leveldb_readoptions_t,
        snapshot: *const leveldb_snapshot_t,
    );
    /// Creates write options (sync off).
    pub fn leveldb_writeoptions_create() -> *mut leveldb_writeoptions_t;
    /// Frees write options.
    pub fn leveldb_writeoptions_destroy(options: *mut leveldb_writeoptions_t);
    /// fsync the log before the write returns.
    pub fn leveldb_writeoptions_set_sync(options: *mut leveldb_writeoptions_t, v: u8);

    // --- cache and memory --------------------------------------------------------------
    /// An LRU block cache of `capacity` bytes.
    pub fn leveldb_cache_create_lru(capacity: usize) -> *mut leveldb_cache_t;
    /// Frees a cache (after every database that uses it is closed).
    pub fn leveldb_cache_destroy(cache: *mut leveldb_cache_t);
    /// Frees memory LevelDB returned (error messages, `get` values, property values).
    pub fn leveldb_free(ptr: *mut c_void);

    // --- version -----------------------------------------------------------------------
    /// Major version of the linked LevelDB.
    pub fn leveldb_major_version() -> c_int;
    /// Minor version of the linked LevelDB.
    pub fn leveldb_minor_version() -> c_int;
}

/// Makes LevelDB read its table files with `pread` instead of memory-mapping them (Linux and
/// macOS; on Windows it changes nothing). Call it before any other LevelDB function that takes
/// or makes options: LevelDB reads the setting once, when it creates its default environment.
///
/// For each random read of a mapped file that is not in the page cache, Linux loads the whole
/// read-ahead window (measured: about 1 MiB for a 1 KiB value). With `pread` it sees that the
/// reads are random and loads only the pages asked for, while the sequential reads of a
/// compaction still get read-ahead (step 18.4).
pub fn read_tables_with_pread() {
    #[cfg(unix)]
    {
        unsafe extern "C" {
            // `leveldb::EnvPosixTestHelper::SetReadOnlyMMapLimit(int)`, in util/env_posix.cc.
            // The C API has no such setting.
            #[link_name = "_ZN7leveldb18EnvPosixTestHelper20SetReadOnlyMMapLimitEi"]
            fn set_read_only_mmap_limit(limit: c_int);
        }
        static ONCE: std::sync::Once = std::sync::Once::new();
        // SAFETY: stores one integer; `Once` keeps two threads from storing it together.
        ONCE.call_once(|| unsafe { set_read_only_mmap_limit(0) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::ptr;

    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(VERSION, "1.0.0-dev");
    }

    #[test]
    fn links_leveldb_1_23() {
        // SAFETY: both functions take no arguments and only return constants.
        let (major, minor) = unsafe { (leveldb_major_version(), leveldb_minor_version()) };
        assert_eq!((major, minor), (1, 23));
    }

    /// Panics with LevelDB's message if `err` is set, and frees it.
    unsafe fn check(err: *mut c_char, what: &str) {
        if !err.is_null() {
            // SAFETY: LevelDB set a NUL-terminated malloc'ed message.
            let msg = unsafe { CStr::from_ptr(err) }
                .to_string_lossy()
                .into_owned();
            unsafe { leveldb_free(err.cast()) };
            panic!("{what}: {msg}");
        }
    }

    /// Raw smoke test of the C API: open, put, get (present and absent), delete, write a batch,
    /// iterate, property, close, then reopen to see the data survived, and destroy.
    #[test]
    fn raw_open_put_get_close() {
        let dir =
            std::env::temp_dir().join(format!("ssdb-leveldb-sys-smoke-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = CString::new(dir.to_str().unwrap()).unwrap();
        // SAFETY: every pointer passed is valid for the call; every handle is freed once.
        unsafe {
            let opts = leveldb_options_create();
            leveldb_options_set_create_if_missing(opts, 1);
            leveldb_options_set_compression(opts, LEVELDB_SNAPPY_COMPRESSION);
            let cache = leveldb_cache_create_lru(8 << 20);
            leveldb_options_set_cache(opts, cache);
            let ropts = leveldb_readoptions_create();
            let wopts = leveldb_writeoptions_create();
            leveldb_writeoptions_set_sync(wopts, 1);

            let mut err: *mut c_char = ptr::null_mut();
            let db = leveldb_open(opts, path.as_ptr(), &mut err);
            check(err, "open");
            assert!(!db.is_null());

            let (k, v) = (b"s:hello", b"\x00\"world\"");
            leveldb_put(
                db,
                wopts,
                k.as_ptr().cast(),
                k.len(),
                v.as_ptr().cast(),
                v.len(),
                &mut err,
            );
            check(err, "put");

            let mut len = 0usize;
            let got = leveldb_get(db, ropts, k.as_ptr().cast(), k.len(), &mut len, &mut err);
            check(err, "get");
            assert!(!got.is_null());
            assert_eq!(std::slice::from_raw_parts(got.cast::<u8>(), len), v);
            leveldb_free(got.cast());

            let missing = leveldb_get(db, ropts, b"nope".as_ptr().cast(), 4, &mut len, &mut err);
            check(err, "get missing");
            assert!(missing.is_null());

            let batch = leveldb_writebatch_create();
            leveldb_writebatch_put(batch, b"a".as_ptr().cast(), 1, b"1".as_ptr().cast(), 1);
            leveldb_writebatch_put(batch, b"b".as_ptr().cast(), 1, b"2".as_ptr().cast(), 1);
            leveldb_writebatch_delete(batch, k.as_ptr().cast(), k.len());
            leveldb_write(db, wopts, batch, &mut err);
            check(err, "write");
            leveldb_writebatch_destroy(batch);

            let iter = leveldb_create_iterator(db, ropts);
            leveldb_iter_seek_to_first(iter);
            let mut keys = Vec::new();
            while leveldb_iter_valid(iter) == 1 {
                let mut klen = 0usize;
                let key = leveldb_iter_key(iter, &mut klen);
                keys.push(std::slice::from_raw_parts(key.cast::<u8>(), klen).to_vec());
                leveldb_iter_next(iter);
            }
            leveldb_iter_get_error(iter, &mut err);
            check(err, "iterate");
            leveldb_iter_destroy(iter);
            assert_eq!(keys, vec![b"a".to_vec(), b"b".to_vec()]);

            let stats = leveldb_property_value(db, c"leveldb.stats".as_ptr());
            assert!(!stats.is_null());
            leveldb_free(stats.cast());
            leveldb_close(db);

            // Reopen: the batch survived the close.
            let db = leveldb_open(opts, path.as_ptr(), &mut err);
            check(err, "reopen");
            let got = leveldb_get(db, ropts, b"b".as_ptr().cast(), 1, &mut len, &mut err);
            check(err, "get after reopen");
            assert_eq!(std::slice::from_raw_parts(got.cast::<u8>(), len), b"2");
            leveldb_free(got.cast());
            leveldb_close(db);

            leveldb_destroy_db(opts, path.as_ptr(), &mut err);
            check(err, "destroy");
            leveldb_readoptions_destroy(ropts);
            leveldb_writeoptions_destroy(wopts);
            leveldb_options_destroy(opts);
            leveldb_cache_destroy(cache);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
