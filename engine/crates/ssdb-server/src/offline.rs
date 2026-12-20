//! Offline repair and backup restore without starting any listener.
use ssdb_core::{
    backup::{Secret, verify_backup},
    core::Core,
    restore::Mode,
};
use ssdb_storage::{LevelStorage, leveldb::Options};
use std::{
    fs::{File, OpenOptions},
    io,
    path::{Path, PathBuf},
};

/// Acquire the exact cross-process lock used by LevelDB, including when the
/// manifest is damaged and opening LevelDB would fail before recovery.
fn repair_lock(path: &Path) -> io::Result<File> {
    let lock = path.join("LOCK");
    if std::fs::symlink_metadata(&lock).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(io::Error::other("LevelDB LOCK cannot be a symbolic link"));
    }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::{Foundation::HANDLE, Storage::FileSystem::LockFile};
        // LevelDB opens LOCK with FILE_SHARE_READ and locks its entire range.
        options.share_mode(1);
        let file = options.open(lock)?;
        // SAFETY: the handle is owned by the returned file, for the entire repair.
        if unsafe { LockFile(file.as_raw_handle() as HANDLE, 0, 0, u32::MAX, u32::MAX) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(file)
    }
    #[cfg(unix)]
    {
        use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
        options.custom_flags(libc::O_NOFOLLOW);
        let file = options.open(lock)?;
        // SAFETY: zero initializes the POSIX flock structure before its fields
        // are assigned; fcntl takes a valid descriptor and reference.
        let mut region: libc::flock = unsafe { std::mem::zeroed() };
        region.l_type = libc::F_WRLCK as _;
        region.l_whence = libc::SEEK_SET as _;
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETLK, &region) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(file)
    }
    #[cfg(not(any(windows, unix)))]
    {
        Err(io::Error::other(
            "Offline repair locking is unavailable on this platform",
        ))
    }
}

pub(crate) async fn run(args: Vec<String>) -> Result<(), Box<dyn std::error::Error>> {
    let mut args = args.into_iter();
    let command = args.next().ok_or("Missing offline command")?;
    let mut path: Option<PathBuf> = None;
    let mut file: Option<PathBuf> = None;
    let mut mode = Mode::Replace;
    let mut passphrase = None;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--path" if path.is_none() => {
                path = Some(args.next().ok_or("Missing database folder")?.into())
            }
            "--mode" if command == "restore" => {
                mode = match args.next().as_deref() {
                    Some("replace") => Mode::Replace,
                    Some("merge") => Mode::Merge,
                    _ => return Err("Restore mode must be replace or merge".into()),
                }
            }
            "--passphrase" if command == "restore" && passphrase.is_none() => {
                passphrase = Some(args.next().ok_or("Missing backup passphrase")?)
            }
            _ if command == "restore" && file.is_none() && !arg.starts_with("--") => {
                file = Some(arg.into())
            }
            _ => return Err(format!("Unexpected offline option {arg}").into()),
        }
    }
    let path = path.ok_or("Offline commands require --path <folder>")?;
    if command == "repair" {
        if !path.is_dir() {
            return Err("Database folder does not exist".into());
        }
        // Avoid creating a LOCK in an arbitrary empty or unrelated folder.
        let known = std::fs::read_dir(&path)?.any(|entry| {
            entry.is_ok_and(|e| {
                let name = e.file_name();
                let name = name.to_string_lossy();
                name == "CURRENT"
                    || name.starts_with("MANIFEST-")
                    || name.ends_with(".ldb")
                    || name.ends_with(".sst")
            })
        });
        if !known {
            return Err("Folder does not contain recognizable LevelDB files".into());
        }
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let guard = repair_lock(&path)
                .map_err(|e| format!("Database must be stopped before repair: {e}"))?;
            LevelStorage::repair(&path).map_err(|e| e.to_string())?;
            drop(guard);
            Ok(())
        })
        .await?
        .map_err(io::Error::other)?;
        println!("LevelDB repair complete; damaged records may have been lost.");
    } else {
        let file = file.ok_or("Restore requires a backup file")?;
        let key = passphrase
            .or_else(|| std::env::var("SSDISKDB_BACKUP_PASSPHRASE").ok())
            .filter(|s| !s.is_empty())
            .map(|s| Secret::Passphrase(zeroize::Zeroizing::new(s)));
        let verify_file = file.clone();
        let verify_key = key.clone();
        tokio::task::spawn_blocking(move || verify_backup(&verify_file, verify_key.as_ref()))
            .await??;
        let core =
            Core::<LevelStorage>::open_level(&path, Default::default(), Options::default()).await?;
        let restored = core.restore(&file, key, mode).await?;
        drop(core);
        println!(
            "{}",
            serde_json::json!({"restored":restored.restored,"skippedExpired":restored.skipped_expired,"mode":if mode==Mode::Replace{"replace"}else{"merge"}})
        );
    }
    Ok(())
}
