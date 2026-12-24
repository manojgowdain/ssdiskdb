//! Safe wrapper over the LevelDB C API (`ssdb-leveldb-sys`).
//!
//! [`Db`] owns one open database folder. It is `Send + Sync`: LevelDB allows concurrent use
//! of one handle from many threads. It is handed out as `Arc<Db>` so that iterators and
//! snapshots can hold it and never outlive it. [`WriteBatch`] groups writes that
//! [`Db::write`] applies atomically; [`Snapshot`] is a fixed view, and [`Iter`] walks a key
//! range of a snapshot in bytewise order. Every error message LevelDB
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

/// A folder path as LevelDB takes it: UTF-8, NUL-terminated.
fn c_path(path: &Path) -> Result<CString> {
    let name = path
        .to_str()
        .ok_or_else(|| Error::new(format!("path is not valid UTF-8: {}", path.display())))?;
    CString::new(name).map_err(|_| Error::new("path contains a NUL byte"))
}

/// Open options. The defaults are those of the `level` package that 0.5 uses, so a folder
/// behaves the same under 1.0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Options {
    /// Built-in Bloom filter bits per key, zero disables it.
    pub bloom_bits_per_key: u8,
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
            bloom_bits_per_key: 0,
            max_file_size: 2 << 20,
        }
    }
}

/// An open LevelDB database. Closed when the last `Arc<Db>` is dropped.
pub struct Db {
    filter: Option<NonNull<sys::leveldb_filterpolicy_t>>,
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

/// LevelDB's default options. The only place that makes them, so table files are always read
/// the way [`sys::read_tables_with_pread`] says.
fn new_options() -> NonNull<sys::leveldb_options_t> {
    sys::read_tables_with_pread();
    // SAFETY: a plain constructor; the caller frees the result.
    nonnull(
        unsafe { sys::leveldb_options_create() },
        "leveldb_options_create",
    )
}

impl Db {
    /// Opens (or, with `create_if_missing`, creates) the database in `path`.
    ///
    /// Fails when the folder is missing and `create_if_missing` is off, when another handle
    /// (in this process or another one) has it open, or when the files are unreadable.
    pub fn open(path: &Path, options: &Options) -> Result<Arc<Db>> {
        let name = c_path(path)?;

        // SAFETY: plain constructors and setters on objects created here; every object is
        // either stored in the returned Db (and freed in Drop) or freed before returning.
        unsafe {
            let opts = new_options();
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
            let filter = (options.bloom_bits_per_key != 0).then(|| {
                nonnull(
                    sys::leveldb_filterpolicy_create_bloom(options.bloom_bits_per_key.into()),
                    "leveldb_filterpolicy_create_bloom",
                )
            });
            if let Some(f) = filter {
                sys::leveldb_options_set_filter_policy(o, f.as_ptr());
            }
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
                if let Some(f) = filter {
                    sys::leveldb_filterpolicy_destroy(f.as_ptr());
                }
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
                filter,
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
        self.get_with(self.read.as_ptr(), key)
    }

    fn get_with(
        &self,
        read: *const sys::leveldb_readoptions_t,
        key: &[u8],
    ) -> Result<Option<Vec<u8>>> {
        let mut len = 0usize;
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: the handle and `read` (ours, or a live snapshot's) are valid for the call.
        let value = unsafe {
            sys::leveldb_get(
                self.db.as_ptr(),
                read,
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

    /// Compacts the keys in `start..=end` (`None`: from the first / to the last key), so that
    /// deleted and overwritten data is dropped and the rest is rewritten into sorted tables.
    pub fn compact_range(&self, start: Option<&[u8]>, end: Option<&[u8]>) {
        let (sp, sl) = start.map_or((ptr::null(), 0), |k| (k.as_ptr().cast(), k.len()));
        let (ep, el) = end.map_or((ptr::null(), 0), |k| (k.as_ptr().cast(), k.len()));
        // SAFETY: null means "no bound" in the C API; slices are valid for the call.
        unsafe { sys::leveldb_compact_range(self.db.as_ptr(), sp, sl, ep, el) };
    }

    /// A LevelDB property such as `leveldb.stats`, `leveldb.sstables` or
    /// `leveldb.num-files-at-level0`, or `None` for an unknown name.
    pub fn property(&self, name: &str) -> Option<String> {
        let name = CString::new(name).ok()?;
        // SAFETY: the name is NUL-terminated; a non-null result is malloc'ed and freed here.
        unsafe {
            let v = sys::leveldb_property_value(self.db.as_ptr(), name.as_ptr());
            if v.is_null() {
                return None;
            }
            let out = CStr::from_ptr(v).to_string_lossy().into_owned();
            sys::leveldb_free(v.cast());
            Some(out)
        }
    }

    /// Rebuilds the folder's metadata from whatever table and log files can still be read,
    /// for a database that no longer opens. Some data may be lost; LevelDB keeps what it
    /// recovers.
    ///
    /// **The folder must not be open.** Unlike [`destroy`](Self::destroy), LevelDB 1.23's
    /// `RepairDB` does not take the `LOCK` file, so it cannot refuse a folder that is in use:
    /// call it only before opening, as the engine's startup repair does.
    pub fn repair(path: &Path) -> Result<()> {
        Self::on_closed_folder(path, |o, name, err| unsafe {
            sys::leveldb_repair_db(o, name, err)
        })
    }

    /// Deletes the database in `path` (its LevelDB files). The folder must not be open.
    pub fn destroy(path: &Path) -> Result<()> {
        Self::on_closed_folder(path, |o, name, err| unsafe {
            sys::leveldb_destroy_db(o, name, err)
        })
    }

    fn on_closed_folder(
        path: &Path,
        call: impl FnOnce(*const sys::leveldb_options_t, *const c_char, *mut *mut c_char),
    ) -> Result<()> {
        let name = c_path(path)?;
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: default options, freed right after the call.
        unsafe {
            let opts = new_options();
            call(opts.as_ptr(), name.as_ptr(), &mut err);
            sys::leveldb_options_destroy(opts.as_ptr());
        }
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

/// A consistent, read-only view of the database at one moment. Later writes are not seen.
/// Holds the database open (`Arc<Db>`) until it is dropped.
pub struct Snapshot {
    db: Arc<Db>,
    snap: NonNull<sys::leveldb_snapshot_t>,
    read: NonNull<sys::leveldb_readoptions_t>,
}

// SAFETY: a LevelDB snapshot is immutable and may be read from many threads; the read
// options pointing at it are only read after construction.
unsafe impl Send for Snapshot {}
// SAFETY: as above.
unsafe impl Sync for Snapshot {}

impl Db {
    /// Takes a snapshot of the current state.
    pub fn snapshot(self: &Arc<Self>) -> Snapshot {
        // SAFETY: the handle is valid; the snapshot is released in Snapshot's Drop, which
        // runs before the Arc it holds can close the database.
        unsafe {
            let snap = sys::leveldb_create_snapshot(self.db.as_ptr());
            let snap = nonnull(snap.cast_mut(), "leveldb_create_snapshot");
            let read = nonnull(
                sys::leveldb_readoptions_create(),
                "leveldb_readoptions_create",
            );
            sys::leveldb_readoptions_set_snapshot(read.as_ptr(), snap.as_ptr());
            Snapshot {
                db: Arc::clone(self),
                snap,
                read,
            }
        }
    }
}

impl Snapshot {
    /// The value `key` had when the snapshot was taken.
    pub fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        self.db.get_with(self.read.as_ptr(), key)
    }

    /// An iterator over the keys in `start..end` (`start` included, `end` excluded, `None`
    /// for no bound), in bytewise order. It starts unpositioned: call a `seek` method first.
    pub fn iter(&self, start: Option<&[u8]>, end: Option<&[u8]>) -> Iter<'_> {
        // SAFETY: the iterator reads through this snapshot's options; Iter borrows the
        // snapshot, so it is destroyed before the snapshot is released.
        let iter = unsafe { sys::leveldb_create_iterator(self.db.db.as_ptr(), self.read.as_ptr()) };
        Iter {
            iter: nonnull(iter, "leveldb_create_iterator"),
            start: start.map(<[u8]>::to_vec),
            end: end.map(<[u8]>::to_vec),
            _snapshot: std::marker::PhantomData,
        }
    }

    /// The database this snapshot belongs to.
    pub fn db(&self) -> &Arc<Db> {
        &self.db
    }
}

impl Drop for Snapshot {
    fn drop(&mut self) {
        // SAFETY: no iterator can still use the snapshot (they borrow it); released once.
        unsafe {
            sys::leveldb_readoptions_destroy(self.read.as_ptr());
            sys::leveldb_release_snapshot(self.db.db.as_ptr(), self.snap.as_ptr());
        }
    }
}

impl fmt::Debug for Snapshot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Snapshot").finish_non_exhaustive()
    }
}

/// A cursor over a key range of a [`Snapshot`], in bytewise key order.
///
/// Move it with [`seek_to_first`](Self::seek_to_first), [`seek_to_last`](Self::seek_to_last),
/// [`seek`](Self::seek), [`next`](Self::next) and [`prev`](Self::prev); read the entry under
/// it with [`key`](Self::key) and [`value`](Self::value) while [`valid`](Self::valid) is true.
/// Leaving the range makes it invalid. Check [`status`](Self::status) after a scan.
pub struct Iter<'s> {
    iter: NonNull<sys::leveldb_iterator_t>,
    start: Option<Vec<u8>>,
    end: Option<Vec<u8>>,
    _snapshot: std::marker::PhantomData<&'s Snapshot>,
}

// SAFETY: a LevelDB iterator may be used from any one thread at a time; it is moved only
// through `&mut self`, and the snapshot it reads is Sync. (Not Sync: moving needs `&mut`.)
unsafe impl Send for Iter<'_> {}

impl Iter<'_> {
    fn raw_valid(&self) -> bool {
        // SAFETY: the iterator is valid while self lives.
        unsafe { sys::leveldb_iter_valid(self.iter.as_ptr()) != 0 }
    }

    fn raw_key(&self) -> &[u8] {
        let mut len = 0usize;
        // SAFETY: only called when raw_valid(); the key lives until the iterator moves, and
        // moving needs `&mut self`, which this shared borrow prevents.
        unsafe {
            let k = sys::leveldb_iter_key(self.iter.as_ptr(), &mut len);
            std::slice::from_raw_parts(k.cast::<u8>(), len)
        }
    }

    /// True when the cursor is on an entry inside the range.
    pub fn valid(&self) -> bool {
        if !self.raw_valid() {
            return false;
        }
        let key = self.raw_key();
        self.start.as_deref().is_none_or(|s| key >= s)
            && self.end.as_deref().is_none_or(|e| key < e)
    }

    /// Moves to the first entry of the range.
    pub fn seek_to_first(&mut self) {
        match self.start.clone() {
            Some(start) => self.seek_raw(&start),
            // SAFETY: the iterator is valid while self lives.
            None => unsafe { sys::leveldb_iter_seek_to_first(self.iter.as_ptr()) },
        }
    }

    /// Moves to the last entry of the range.
    pub fn seek_to_last(&mut self) {
        let end = self.end.clone();
        // SAFETY: the iterator is valid while self lives.
        unsafe {
            match end {
                Some(end) => {
                    // The first key ≥ end, then one back; past the last key, the last key.
                    self.seek_raw(&end);
                    if self.raw_valid() {
                        sys::leveldb_iter_prev(self.iter.as_ptr());
                    } else {
                        sys::leveldb_iter_seek_to_last(self.iter.as_ptr());
                    }
                }
                None => sys::leveldb_iter_seek_to_last(self.iter.as_ptr()),
            }
        }
    }

    /// Moves to the first entry with a key ≥ `key` (and inside the range).
    pub fn seek(&mut self, key: &[u8]) {
        match self.start.clone() {
            Some(start) if key < start.as_slice() => self.seek_raw(&start),
            _ => self.seek_raw(key),
        }
    }

    fn seek_raw(&mut self, key: &[u8]) {
        // SAFETY: LevelDB copies what it needs from the key during the call.
        unsafe { sys::leveldb_iter_seek(self.iter.as_ptr(), key.as_ptr().cast(), key.len()) };
    }

    /// Moves to the next entry. Only call while [`valid`](Self::valid).
    pub fn next(&mut self) {
        assert!(self.raw_valid(), "Iter::next on an invalid iterator");
        // SAFETY: LevelDB requires a valid iterator, checked above.
        unsafe { sys::leveldb_iter_next(self.iter.as_ptr()) };
    }

    /// Moves to the previous entry. Only call while [`valid`](Self::valid).
    pub fn prev(&mut self) {
        assert!(self.raw_valid(), "Iter::prev on an invalid iterator");
        // SAFETY: LevelDB requires a valid iterator, checked above.
        unsafe { sys::leveldb_iter_prev(self.iter.as_ptr()) };
    }

    /// The current key. Only call while [`valid`](Self::valid).
    pub fn key(&self) -> &[u8] {
        assert!(self.valid(), "Iter::key on an invalid iterator");
        self.raw_key()
    }

    /// The current value. Only call while [`valid`](Self::valid).
    pub fn value(&self) -> &[u8] {
        assert!(self.valid(), "Iter::value on an invalid iterator");
        let mut len = 0usize;
        // SAFETY: as in raw_key().
        unsafe {
            let v = sys::leveldb_iter_value(self.iter.as_ptr(), &mut len);
            std::slice::from_raw_parts(v.cast::<u8>(), len)
        }
    }

    /// An error LevelDB met while iterating (a corrupt block, an I/O error), if any.
    pub fn status(&self) -> Result<()> {
        let mut err: *mut c_char = ptr::null_mut();
        // SAFETY: the iterator is valid while self lives.
        unsafe { sys::leveldb_iter_get_error(self.iter.as_ptr(), &mut err) };
        check(err)
    }
}

impl Drop for Iter<'_> {
    fn drop(&mut self) {
        // SAFETY: destroyed once, while its snapshot (borrowed) is still alive.
        unsafe { sys::leveldb_iter_destroy(self.iter.as_ptr()) };
    }
}

impl fmt::Debug for Iter<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Iter")
            .field("valid", &self.valid())
            .finish_non_exhaustive()
    }
}

impl Drop for Db {
    fn drop(&mut self) {
        // SAFETY: Drop runs once, after every Arc (and so every user) is gone. Close the
        // database before freeing the cache it uses.
        unsafe {
            sys::leveldb_close(self.db.as_ptr());
            if let Some(f) = self.filter {
                sys::leveldb_filterpolicy_destroy(f.as_ptr());
            }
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
            let snap = db.snapshot();
            let (a, b) = (snap.get(b"a").unwrap(), snap.get(b"b").unwrap());
            assert_eq!(a, b, "a batch was seen half applied");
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
    /// Keys whose bytewise order differs from UTF-16 order: U+FFFF (`EF BF BF`) sorts before
    /// U+1F600 (`F0 9F 98 80`) in bytes, after it in UTF-16. LevelDB (and 0.5 on disk) use bytes.
    const KEYS: [&[u8]; 8] = [
        b"\x00",
        b"a",
        b"b",
        b"b\x00",
        b"z",
        b"\xEF\xBF\xBF",
        b"\xF0\x9F\x98\x80",
        b"\xFF",
    ];

    fn filled() -> (TempDir, Arc<Db>) {
        let dir = TempDir::new("iter");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        // Written in reverse, so the order seen comes from LevelDB, not from insertion.
        for k in KEYS.iter().rev() {
            db.put(k, &[b'v', k[0]], false).unwrap();
        }
        (dir, db)
    }

    fn forward(it: &mut Iter<'_>) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        it.seek_to_first();
        while it.valid() {
            out.push(it.key().to_vec());
            it.next();
        }
        it.status().unwrap();
        out
    }

    fn backward(it: &mut Iter<'_>) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        it.seek_to_last();
        while it.valid() {
            out.push(it.key().to_vec());
            it.prev();
        }
        it.status().unwrap();
        out
    }

    fn keys(list: &[&[u8]]) -> Vec<Vec<u8>> {
        list.iter().map(|k| k.to_vec()).collect()
    }

    #[test]
    fn full_scan_is_bytewise_both_ways() {
        let (_dir, db) = filled();
        let snap = db.snapshot();
        let mut it = snap.iter(None, None);
        assert_eq!(forward(&mut it), keys(&KEYS));
        let mut reversed = keys(&KEYS);
        reversed.reverse();
        assert_eq!(backward(&mut it), reversed);
        it.seek_to_first();
        assert_eq!(it.value(), b"v\x00");
    }

    #[test]
    fn ranges_include_start_and_exclude_end() {
        let (_dir, db) = filled();
        let snap = db.snapshot();
        /// (start, end, keys expected in the range)
        type Case<'a> = (Option<&'a [u8]>, Option<&'a [u8]>, &'a [&'a [u8]]);
        let cases: [Case; 7] = [
            (Some(b"a"), Some(b"z"), &[b"a", b"b", b"b\x00"]),
            (Some(b"b"), Some(b"b\x00"), &[b"b"]),
            // Only U+FFFF: the emoji starts with F0, after EF BF BF.
            (Some(b"\xEF"), Some(b"\xF0"), &[b"\xEF\xBF\xBF"]),
            (
                Some(b"\xEF\xBF\xBF"),
                None,
                &[b"\xEF\xBF\xBF", b"\xF0\x9F\x98\x80", b"\xFF"],
            ),
            (None, Some(b"a"), &[b"\x00"]),
            (Some(b"c"), Some(b"d"), &[]),
            (Some(b"\xFF\x00"), None, &[]),
        ];
        for (start, end, want) in cases {
            let mut it = snap.iter(start, end);
            assert_eq!(forward(&mut it), keys(want), "forward {start:?}..{end:?}");
            let mut rev = keys(want);
            rev.reverse();
            assert_eq!(backward(&mut it), rev, "backward {start:?}..{end:?}");
        }
    }

    #[test]
    fn seek_lands_on_the_first_key_at_or_after() {
        let (_dir, db) = filled();
        let snap = db.snapshot();
        let mut it = snap.iter(Some(b"a"), Some(b"\xF0"));
        it.seek(b"b\x00");
        assert_eq!(it.key(), b"b\x00");
        it.seek(b"c");
        assert_eq!(it.key(), b"z");
        // Before the range: clamped to its start.
        it.seek(b"\x00");
        assert_eq!(it.key(), b"a");
        // Past the range: invalid.
        it.seek(b"\xF0");
        assert!(!it.valid());
        // next then prev returns to the same key.
        it.seek(b"b");
        it.next();
        it.prev();
        assert_eq!(it.key(), b"b");
    }

    #[test]
    fn snapshot_does_not_see_later_writes() {
        let (_dir, db) = filled();
        let snap = db.snapshot();
        db.put(b"new", b"1", false).unwrap();
        db.put(b"a", b"changed", false).unwrap();
        db.delete(b"z", false).unwrap();
        let mut batch = WriteBatch::new();
        batch.put(b"m", b"1").delete(b"b");
        db.write(&batch, true).unwrap();

        assert_eq!(snap.get(b"new").unwrap(), None);
        assert_eq!(snap.get(b"a").unwrap().as_deref(), Some(&b"va"[..]));
        assert_eq!(snap.get(b"z").unwrap().as_deref(), Some(&b"vz"[..]));
        assert_eq!(forward(&mut snap.iter(None, None)), keys(&KEYS));

        // A new snapshot sees them.
        let now = db.snapshot();
        assert_eq!(now.get(b"a").unwrap().as_deref(), Some(&b"changed"[..]));
        let seen = forward(&mut now.iter(Some(b"a"), Some(b"\xEF")));
        assert_eq!(seen, keys(&[b"a", b"b\x00", b"m", b"new"]));
    }

    #[test]
    fn a_snapshot_keeps_the_database_open() {
        let dir = TempDir::new("snap-arc");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        db.put(b"k", b"v", false).unwrap();
        let snap = db.snapshot();
        drop(db);
        // The handle lives on inside the snapshot: still readable, folder still locked.
        assert_eq!(snap.get(b"k").unwrap().as_deref(), Some(&b"v"[..]));
        assert!(
            Db::open(&dir.0, &Options::default())
                .unwrap_err()
                .is_lock_conflict()
        );
        drop(snap);
        Db::open(&dir.0, &Options::default()).expect("closed with the last snapshot");
    }
    /// Step 18.4: mapped table files made each uncached read load about 1 MiB.
    #[cfg(target_os = "linux")]
    #[test]
    fn table_files_are_not_memory_mapped() {
        let dir = TempDir::new("pread");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        for i in 0..2000 {
            db.put(format!("k{i:05}").as_bytes(), &[7; 100], false)
                .unwrap();
        }
        db.compact_range(None, None);
        assert!(db.get(b"k00500").unwrap().is_some());
        let folder = dir.0.to_str().unwrap();
        let tables = |text: String| {
            text.lines()
                .filter(|l| l.contains(folder) && l.contains(".ldb"))
                .count()
        };
        let open: String = std::fs::read_dir("/proc/self/fd")
            .unwrap()
            .filter_map(|e| std::fs::read_link(e.ok()?.path()).ok())
            .map(|p| format!("{}\n", p.display()))
            .collect();
        assert!(tables(open) > 0, "no table file is open");
        let mapped = std::fs::read_to_string("/proc/self/maps").unwrap();
        assert_eq!(tables(mapped), 0, "a table file is memory-mapped");
    }

    #[test]
    fn compact_range_drops_deleted_data_and_keeps_the_rest() {
        let dir = TempDir::new("compact");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        let value = vec![b'x'; 1000];
        for i in 0..2000u32 {
            db.put(format!("k{i:05}").as_bytes(), &value, false)
                .unwrap();
        }
        for i in 0..1000u32 {
            db.delete(format!("k{i:05}").as_bytes(), false).unwrap();
        }
        db.compact_range(None, None);
        let tables = std::fs::read_dir(&dir.0)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .path()
                    .extension()
                    .is_some_and(|x| x == "ldb")
            })
            .count();
        assert!(tables > 0, "compaction wrote no .ldb table");
        assert_eq!(db.get(b"k00999").unwrap(), None);
        assert_eq!(db.get(b"k01000").unwrap().as_deref(), Some(&value[..]));
        // A bounded range works too.
        db.compact_range(Some(b"k01500"), Some(b"k01600"));
        assert_eq!(db.get(b"k01550").unwrap().as_deref(), Some(&value[..]));
    }

    #[test]
    fn property_returns_stats_and_none_for_unknown_names() {
        let dir = TempDir::new("prop");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        db.put(b"k", b"v", false).unwrap();
        let stats = db.property("leveldb.stats").unwrap();
        assert!(stats.contains("Compactions"), "{stats}");
        assert_eq!(
            db.property("leveldb.num-files-at-level0").as_deref(),
            Some("0")
        );
        assert!(db.property("leveldb.sstables").is_some());
        assert_eq!(db.property("leveldb.no-such-property"), None);
        assert_eq!(db.property("bad\0name"), None);
    }

    #[test]
    fn repair_recovers_a_folder_that_lost_its_manifest() {
        let dir = TempDir::new("repair");
        {
            let db = Db::open(&dir.0, &Options::default()).unwrap();
            for i in 0..100u32 {
                db.put(format!("k{i}").as_bytes(), b"v", false).unwrap();
            }
            db.compact_range(None, None);
            db.put(b"in-log", b"still here", true).unwrap();
        }
        // Lose the metadata: CURRENT and every MANIFEST.
        for entry in std::fs::read_dir(&dir.0).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if name == "CURRENT" || name.starts_with("MANIFEST-") {
                std::fs::remove_file(path).unwrap();
            }
        }
        let options = Options {
            create_if_missing: false,
            ..Options::default()
        };
        assert!(Db::open(&dir.0, &options).is_err(), "opens without CURRENT");
        Db::repair(&dir.0).unwrap();
        let db = Db::open(&dir.0, &options).unwrap();
        assert_eq!(db.get(b"k42").unwrap().as_deref(), Some(&b"v"[..]));
        assert_eq!(
            db.get(b"in-log").unwrap().as_deref(),
            Some(&b"still here"[..])
        );
    }

    #[test]
    fn destroy_deletes_the_database() {
        let dir = TempDir::new("destroy");
        let db = Db::open(&dir.0, &Options::default()).unwrap();
        db.put(b"k", b"v", true).unwrap();
        assert!(
            Db::destroy(&dir.0).unwrap_err().is_lock_conflict(),
            "destroy while open"
        );
        drop(db);
        Db::destroy(&dir.0).unwrap();
        assert!(!dir.0.join("CURRENT").exists());
        let options = Options {
            create_if_missing: false,
            ..Options::default()
        };
        assert!(Db::open(&dir.0, &options).unwrap_err().is_not_found());
        // Destroying a folder that holds no database is not an error.
        Db::destroy(&dir.0).unwrap();
    }
}
