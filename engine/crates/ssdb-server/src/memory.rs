//! How much memory the engine uses for speed (step 18.10).
//!
//! Data lives on disk. Memory only holds copies that make reads and writes faster, always
//! within a budget: by default an eighth of the memory this machine (or container) has,
//! between 16 and 256 MiB. Half goes to the value cache, three eighths to LevelDB's block
//! cache and an eighth to its two write buffers. A setting given by hand wins over its share.

const MIB: usize = 1 << 20;
/// Limits of the automatic budget.
pub const LEAST: usize = 16 * MIB;
/// See [`LEAST`].
pub const MOST: usize = 256 * MIB;

/// The parts of a memory budget, in bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shares {
    /// Decoded values of recently read keys.
    pub value_cache: usize,
    /// LevelDB's uncompressed table blocks.
    pub block_cache: usize,
    /// One LevelDB write buffer; up to two exist at a time.
    pub write_buffer: usize,
}
/// Divides a budget.
pub fn divide(budget: usize) -> Shares {
    Shares {
        value_cache: budget / 2,
        block_cache: budget / 8 * 3,
        write_buffer: (budget / 16).clamp(MIB, 64 * MIB),
    }
}
/// The automatic budget for a machine with `total` bytes, when that is known.
pub fn automatic(total: Option<u64>) -> usize {
    match total {
        Some(total) => usize::try_from(total / 8)
            .unwrap_or(MOST)
            .clamp(LEAST, MOST),
        None => 64 * MIB,
    }
}
/// The memory this process may use: the machine's, or a smaller container limit.
pub fn total() -> Option<u64> {
    let machine = machine();
    match container() {
        Some(limit) => Some(machine.map_or(limit, |m| m.min(limit))),
        None => machine,
    }
}
#[cfg(windows)]
fn machine() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // The structure is ours and says its own size, as the call requires.
    (unsafe { GlobalMemoryStatusEx(&mut status) } != 0).then_some(status.ullTotalPhys)
}
#[cfg(unix)]
fn machine() -> Option<u64> {
    // Safe to call with any name; an unknown one answers -1.
    let (pages, size) = unsafe {
        (
            libc::sysconf(libc::_SC_PHYS_PAGES),
            libc::sysconf(libc::_SC_PAGESIZE),
        )
    };
    u64::try_from(pages)
        .ok()?
        .checked_mul(u64::try_from(size).ok()?)
}
/// The limit of a Linux control group (Docker `--memory`), version 2 or 1.
fn container() -> Option<u64> {
    [
        "/sys/fs/cgroup/memory.max",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
    ]
    .iter()
    .find_map(|file| std::fs::read_to_string(file).ok()?.trim().parse().ok())
}

#[test]
fn memory_budget_is_small_and_bounded() {
    const GIB: u64 = 1 << 30;
    assert_eq!(automatic(Some(64 << 20)), LEAST);
    assert_eq!(automatic(Some(GIB)), 128 * MIB);
    assert_eq!(automatic(Some(64 * GIB)), MOST);
    assert_eq!(automatic(None), 64 * MIB);
    for budget in [LEAST, 100 * MIB, MOST] {
        let s = divide(budget);
        assert!(s.value_cache + s.block_cache + 2 * s.write_buffer <= budget);
        assert!(s.value_cache > 0 && s.block_cache > 0 && s.write_buffer >= MIB);
    }
    assert!(total().is_some_and(|t| t > 256 << 20));
}
