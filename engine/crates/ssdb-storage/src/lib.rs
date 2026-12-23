//! The storage layer of the engine.
//!
//! - [`Storage`]: what the core needs from a key-value store (get, multi_get, atomic batch
//!   writes, consistent snapshots, ordered scans, compaction, properties). Keys and values are
//!   bytes; order is bytewise, as on disk. The core never sees LevelDB types.
//! - [`LevelStorage`]: the implementation on a LevelDB folder (the [`leveldb`] module is the
//!   safe wrapper over the C API).
//! - [`MemStorage`]: the same behaviour in memory, for unit tests of the layers above.
//! - [`AsyncStorage`]: calls any [`Storage`] from async code: small calls in place, on at most
//!   half of the runtime's threads, everything else on tokio's blocking thread pool.
//!
//! Scans return owned entries, a page at a time (`limit`): a LevelDB iterator borrows its
//! snapshot and cannot cross an `.await`. To read the next page, scan again from
//! `Bound::Excluded(last_key)` on the same snapshot.

use std::fmt;
use std::ops::Bound;

mod asyncs;
mod level;
pub mod leveldb;
mod mem;

pub use asyncs::{AsyncStorage, staged, staging};
pub use level::{LevelSnapshot, LevelStorage};
pub use mem::{MemSnapshot, MemStorage};

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// What went wrong in a storage call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// The folder is already open (by this process or another one).
    LockConflict,
    /// The folder holds no database and creating one was not allowed.
    NotFound,
    /// Corrupt data, or an I/O error, or anything else the store reported.
    Other,
}

/// A storage error: its kind and the store's message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    kind: ErrorKind,
    message: String,
}

impl Error {
    /// An error of `kind` with `message`.
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    /// The kind of error.
    pub fn kind(&self) -> ErrorKind {
        self.kind
    }

    /// The store's message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "storage: {}", self.message)
    }
}

impl std::error::Error for Error {}

impl From<leveldb::Error> for Error {
    fn from(e: leveldb::Error) -> Self {
        let kind = if e.is_lock_conflict() {
            ErrorKind::LockConflict
        } else if e.is_not_found() {
            ErrorKind::NotFound
        } else {
            ErrorKind::Other
        };
        Self::new(kind, e.message())
    }
}

/// Result of a storage call.
pub type Result<T> = std::result::Result<T, Error>;

/// A key and its value.
pub type Entry = (Vec<u8>, Vec<u8>);

/// One operation of a [`Batch`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BatchOp {
    /// Store the value under the key.
    Put(Vec<u8>, Vec<u8>),
    /// Delete the key (no error when it is absent).
    Delete(Vec<u8>),
}

/// Puts and deletes applied atomically, in order, by [`Storage::write`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Batch {
    ops: Vec<BatchOp>,
}

impl Batch {
    /// An empty batch.
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a put.
    pub fn put(&mut self, key: impl Into<Vec<u8>>, value: impl Into<Vec<u8>>) -> &mut Self {
        self.ops.push(BatchOp::Put(key.into(), value.into()));
        self
    }

    /// Adds a delete.
    pub fn delete(&mut self, key: impl Into<Vec<u8>>) -> &mut Self {
        self.ops.push(BatchOp::Delete(key.into()));
        self
    }

    /// The operations, in order.
    pub fn ops(&self) -> &[BatchOp] {
        &self.ops
    }

    /// Bytes of the keys and values.
    pub fn byte_len(&self) -> usize {
        let size = |op: &BatchOp| match op {
            BatchOp::Put(k, v) => k.len() + v.len(),
            BatchOp::Delete(k) => k.len(),
        };
        self.ops.iter().map(size).sum()
    }

    /// Number of operations.
    pub fn len(&self) -> usize {
        self.ops.len()
    }

    /// True when there are no operations.
    pub fn is_empty(&self) -> bool {
        self.ops.is_empty()
    }
}

/// A range of keys in bytewise order. Each end is included, excluded or open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyRange {
    /// Lower end.
    pub start: Bound<Vec<u8>>,
    /// Upper end.
    pub end: Bound<Vec<u8>>,
}

impl KeyRange {
    /// Every key.
    pub fn all() -> Self {
        Self {
            start: Bound::Unbounded,
            end: Bound::Unbounded,
        }
    }

    /// Every key that starts with `prefix`.
    pub fn prefix(prefix: &[u8]) -> Self {
        Self {
            start: Bound::Included(prefix.to_vec()),
            end: prefix_end(prefix).map_or(Bound::Unbounded, Bound::Excluded),
        }
    }

    /// `start..end`: `start` included, `end` excluded.
    pub fn between(start: &[u8], end: &[u8]) -> Self {
        Self {
            start: Bound::Included(start.to_vec()),
            end: Bound::Excluded(end.to_vec()),
        }
    }

    /// True when `key` is inside the range.
    pub fn contains(&self, key: &[u8]) -> bool {
        let above = match &self.start {
            Bound::Included(s) => key >= s.as_slice(),
            Bound::Excluded(s) => key > s.as_slice(),
            Bound::Unbounded => true,
        };
        let below = match &self.end {
            Bound::Included(e) => key <= e.as_slice(),
            Bound::Excluded(e) => key < e.as_slice(),
            Bound::Unbounded => true,
        };
        above && below
    }

    /// The same range as `[start, end)`, the form LevelDB iterators take. In bytewise order
    /// the key right after `k` is `k + [0]`, so `Excluded(k)` starts at `k + [0]` and
    /// `Included(k)` ends before `k + [0]`.
    pub fn half_open(&self) -> (Option<Vec<u8>>, Option<Vec<u8>>) {
        let after = |k: &Vec<u8>| {
            let mut v = k.clone();
            v.push(0);
            v
        };
        let start = match &self.start {
            Bound::Included(s) => Some(s.clone()),
            Bound::Excluded(s) => Some(after(s)),
            Bound::Unbounded => None,
        };
        let end = match &self.end {
            Bound::Included(e) => Some(after(e)),
            Bound::Excluded(e) => Some(e.clone()),
            Bound::Unbounded => None,
        };
        (start, end)
    }
}

/// The smallest key greater than every key that starts with `prefix`, or `None` when there
/// is none (the prefix is empty or all `FF` bytes).
pub fn prefix_end(prefix: &[u8]) -> Option<Vec<u8>> {
    let mut end = prefix.to_vec();
    while let Some(last) = end.pop() {
        if last < 0xFF {
            end.push(last + 1);
            return Some(end);
        }
    }
    None
}

/// Scan direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Direction {
    /// Ascending bytewise key order.
    #[default]
    Forward,
    /// Descending bytewise key order.
    Backward,
}

/// A consistent, read-only view of a store at one moment. Cheap to clone; clones share the
/// same view.
pub trait StorageSnapshot: Clone + Send + Sync + 'static {
    /// The value of `key` in this view.
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>>;

    /// The values of `keys`, in the same order, all from this view.
    fn multi_get(&self, keys: &[&[u8]]) -> Result<Vec<Option<Vec<u8>>>> {
        keys.iter().map(|k| self.get(k)).collect()
    }

    /// Up to `limit` entries of `range` (`None`: all of them) in `direction`.
    fn scan(
        &self,
        range: &KeyRange,
        direction: Direction,
        limit: Option<usize>,
    ) -> Result<Vec<Entry>>;
}

/// A key-value store as the engine core uses it. Every method blocks: from async code, use
/// [`AsyncStorage`].
pub trait Storage: Send + Sync + 'static {
    /// Persistent store folder, if any.
    fn directory(&self) -> Option<&std::path::Path> {
        None
    }
    /// This store's snapshot type.
    type Snapshot: StorageSnapshot;

    /// The current value of `key`.
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>>;

    /// The current values of `keys`, in the same order, read from one consistent view.
    fn multi_get(&self, keys: &[&[u8]]) -> Result<Vec<Option<Vec<u8>>>> {
        self.snapshot().multi_get(keys)
    }

    /// Applies `batch` atomically. With `sync`, it is on disk before this returns.
    fn write(&self, batch: &Batch, sync: bool) -> Result<()>;

    /// A consistent view of the current state.
    fn snapshot(&self) -> Self::Snapshot;

    /// Up to `limit` entries of `range` in `direction`, from `snapshot` (or from a new
    /// snapshot when `None`).
    fn iter(
        &self,
        range: &KeyRange,
        direction: Direction,
        limit: Option<usize>,
        snapshot: Option<&Self::Snapshot>,
    ) -> Result<Vec<Entry>> {
        match snapshot {
            Some(s) => s.scan(range, direction, limit),
            None => self.snapshot().scan(range, direction, limit),
        }
    }

    /// Compacts the keys in `range` (drops deleted and overwritten data).
    fn compact(&self, range: &KeyRange) -> Result<()>;

    /// A store property (for LevelDB: `leveldb.stats` and the like), or `None`.
    fn property(&self, name: &str) -> Option<String>;
}

#[cfg(test)]
pub(crate) mod suite;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(VERSION, "1.0.0-dev");
    }

    #[test]
    fn prefix_end_and_ranges() {
        assert_eq!(prefix_end(b"h:"), Some(b"h;".to_vec()));
        assert_eq!(prefix_end(b"a\xFF\xFF"), Some(b"b".to_vec()));
        assert_eq!(prefix_end(b"\xFF\xFF"), None);
        assert_eq!(prefix_end(b""), None);
        let r = KeyRange::prefix(b"h:");
        assert!(
            r.contains(b"h:") && r.contains(b"h:\xFF") && !r.contains(b"h;") && !r.contains(b"h")
        );
        let r = KeyRange {
            start: Bound::Excluded(b"a".to_vec()),
            end: Bound::Included(b"c".to_vec()),
        };
        assert_eq!(
            r.half_open(),
            (Some(b"a\x00".to_vec()), Some(b"c\x00".to_vec()))
        );
        assert!(
            !r.contains(b"a") && r.contains(b"a\x00") && r.contains(b"c") && !r.contains(b"c\x00")
        );
    }
}
