//! Where hostd's local endpoint is, and whether that place is private: the rules of
//! `apps/host/src/transport/places.ts` for the side of a client (ADR-0046).
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use super::Failure;

#[cfg(unix)]
pub type Stream = tokio::net::UnixStream;
#[cfg(windows)]
pub type Stream = tokio::net::windows::named_pipe::NamedPipeClient;

/// The longest key of the contract, and more than the name of a pipe.
const MAX_FILE_BYTES: u64 = 256;

/// The data directory of hostd: `HN_DATA_DIR`, or `.homenode` in the home of the user. As in `cli/index.ts`.
pub fn data_dir() -> Option<PathBuf> {
    let named = std::env::var_os("HN_DATA_DIR").filter(|dir| !dir.is_empty());
    let dir = named
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".homenode")))?;
    std::path::absolute(dir).ok()
}

fn read_short(path: &Path) -> io::Result<String> {
    let mut text = String::new();
    File::open(path)?
        .take(MAX_FILE_BYTES)
        .read_to_string(&mut text)?;
    Ok(text)
}

/// Refuses a place that another user could have made or changed. Else the key would only prove that whoever listens
/// also wrote the key.
#[cfg(unix)]
fn check_private(data: &Path, local: &Path) -> Result<(), Failure> {
    use std::os::unix::fs::MetadataExt;
    let me = rustix::process::getuid().as_raw();
    // First, because nothing in a directory of another user may be looked at.
    let data = fs::symlink_metadata(data).map_err(|_| Failure::NotRunning)?;
    if data.uid() != me || data.mode() & 0o022 != 0 {
        return Err(Failure::UnsafeDirectory);
    }
    let local = fs::symlink_metadata(local).map_err(|_| Failure::NotRunning)?;
    if !local.is_dir() || local.uid() != me || local.mode() & 0o777 != 0o700 {
        return Err(Failure::UnsafeDirectory);
    }
    Ok(())
}

/// Only a pipe of this machine: another name could lead to a host elsewhere (C-03).
#[cfg_attr(unix, allow(dead_code))]
pub fn is_pipe_name(name: &str) -> bool {
    name.strip_prefix(r"\\.\pipe\homenode-").is_some_and(|id| {
        id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// The key of the hostd that serves this directory, and a connection to whoever listens there. The key is read
/// first, so that only the hostd that wrote it can match. Any of the files can be missing, or left over from a crash.
pub async fn open(data_dir: &Path) -> Result<(String, Stream), Failure> {
    let gone = |_: io::Error| Failure::NotRunning;
    // The real path, so that no link hides where it is.
    let data = fs::canonicalize(data_dir).map_err(gone)?;
    let local = data.join("local");
    #[cfg(unix)]
    check_private(&data, &local)?;
    let key = read_short(&local.join("key")).map_err(gone)?;
    let stream = connect(&local).await.map_err(gone)?;
    Ok((key, stream))
}

#[cfg(unix)]
async fn connect(local: &Path) -> io::Result<Stream> {
    Stream::connect(local.join("hostd.sock")).await
}

#[cfg(windows)]
async fn connect(local: &Path) -> io::Result<Stream> {
    const ERROR_PIPE_BUSY: i32 = 231;
    let name = read_short(&local.join("pipe"))?;
    if !is_pipe_name(&name) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    loop {
        // By default tokio lets the other end learn who we are, but not act as us.
        match tokio::net::windows::named_pipe::ClientOptions::new().open(&name) {
            // hostd is about to offer the next place. The caller has a time limit.
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            other => return other,
        }
    }
}

/// Whether a hostd has this data directory, also one that does not listen yet, or no longer. It holds the write lock
/// of the SQLite database `lock.db`, which in WAL mode is byte 120 of its `-shm` file (`cli/node.ts`). This only
/// looks: a lock taken here, however short, could stop a hostd that is about to start.
pub fn is_taken(data_dir: &Path) -> bool {
    File::open(data_dir.join("lock.db-shm")).is_ok_and(|file| is_locked(&file))
}

const WRITE_LOCK_BYTE: u64 = 120;

#[cfg(unix)]
fn is_locked(file: &File) -> bool {
    use rustix::process::{Flock, FlockOffsetType, FlockType, fcntl_getlk};
    let read = Flock {
        start: WRITE_LOCK_BYTE as _,
        length: 1,
        pid: None,
        typ: FlockType::ReadLock,
        offset_type: FlockOffsetType::Set,
    };
    fcntl_getlk(file, &read).is_ok_and(|other| other.is_some())
}

#[cfg(windows)]
fn is_locked(file: &File) -> bool {
    use std::os::windows::fs::FileExt;
    const ERROR_LOCK_VIOLATION: i32 = 33;
    // Windows lets nobody else read a byte that is locked for writing.
    let read = file.seek_read(&mut [0], WRITE_LOCK_BYTE);
    read.is_err_and(|error| error.raw_os_error() == Some(ERROR_LOCK_VIOLATION))
}

#[cfg(test)]
mod tests {
    use super::is_pipe_name;

    #[test]
    fn c_03_only_a_pipe_of_this_machine_is_a_pipe_of_hostd() {
        let id = "0123456789abcdef".repeat(2);
        assert!(is_pipe_name(&format!(r"\\.\pipe\homenode-{id}")));
        for name in [
            format!(r"\\example.com\pipe\homenode-{id}"),
            format!(r"\\.\pipe\homenode-{id}0"),
            format!(r"\\.\pipe\homenode-{id}").to_uppercase(),
            format!("\\\\.\\pipe\\homenode-{id}\n"),
            format!(r"\\.\pipe\other-{id}"),
            r"\\.\pipe\homenode-".to_owned(),
            String::new(),
        ] {
            assert!(!is_pipe_name(&name), "{name}");
        }
    }
}
