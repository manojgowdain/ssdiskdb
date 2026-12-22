//! Monotonic process samples for the dashboard's interval calculations.
use serde_json::{Value, json};

pub(crate) fn sample() -> Value {
    let mut value = platform();
    value["processId"] = json!(std::process::id());
    value
}

#[cfg(windows)]
fn platform() -> Value {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::{
            ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::{GetCurrentProcess, GetProcessIoCounters, GetProcessTimes, IO_COUNTERS},
        },
    };
    // SAFETY: calls target the current process and write into initialized, correctly sized structs.
    unsafe {
        let process = GetCurrentProcess();
        let (mut creation, mut exit, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
        let cpu = (GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user) != 0)
            .then(|| (ticks(kernel) + ticks(user)) as f64 / 10_000.);
        let mut memory = PROCESS_MEMORY_COUNTERS {
            cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
            ..Default::default()
        };
        let rss = (GetProcessMemoryInfo(process, &mut memory, memory.cb) != 0)
            .then_some(memory.WorkingSetSize);
        let mut io = IO_COUNTERS::default();
        let io_ok = GetProcessIoCounters(process, &mut io) != 0;
        json!({"cpuTimeMs":cpu,"residentBytes":rss,"ioReadBytes":io_ok.then_some(io.ReadTransferCount),"ioWriteBytes":io_ok.then_some(io.WriteTransferCount),"ioKind":"process transfer (file, network and device I/O)"})
    }
}
#[cfg(target_os = "linux")]
fn platform() -> Value {
    let stat = std::fs::read_to_string("/proc/self/stat").ok();
    let values = stat
        .as_deref()
        .and_then(|s| s.rsplit_once(')'))
        .map(|(_, s)| s.split_ascii_whitespace().collect::<Vec<_>>())
        .unwrap_or_default();
    // SAFETY: sysconf reads system constants and does not dereference pointers.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    let field = |i: usize| values.get(i).and_then(|s| s.parse::<u64>().ok());
    let cpu = field(11)
        .zip(field(12))
        .filter(|_| ticks > 0)
        .map(|(u, k)| (u + k) as f64 * 1000. / ticks as f64);
    let rss = field(21)
        .filter(|_| page > 0)
        .map(|r| r.saturating_mul(page as u64));
    let io = std::fs::read_to_string("/proc/self/io").ok();
    let bytes = |name: &str| {
        io.as_ref().and_then(|s| {
            s.lines().find_map(|l| {
                l.split_once(':')
                    .filter(|(k, _)| *k == name)
                    .and_then(|(_, v)| v.trim().parse::<u64>().ok())
            })
        })
    };
    json!({"cpuTimeMs":cpu,"residentBytes":rss,"ioReadBytes":bytes("read_bytes"),"ioWriteBytes":bytes("write_bytes"),"ioKind":"process storage I/O"})
}
#[cfg(not(any(windows, target_os = "linux")))]
fn platform() -> Value {
    json!({"cpuTimeMs":null,"residentBytes":null,"ioReadBytes":null,"ioWriteBytes":null,"ioKind":"unavailable"})
}
