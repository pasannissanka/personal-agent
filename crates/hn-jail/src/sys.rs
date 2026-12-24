//! OS bindings: the only module of this crate with `unsafe` (C-25).
#![allow(unsafe_code)]

use std::collections::BTreeSet;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::{Mutex, PoisonError};

static TAKEN: Mutex<BTreeSet<RawFd>> = Mutex::new(BTreeSet::new());

/// Takes ownership of a descriptor this process inherited. `None` for stdio, for a number that is not open, and
/// for one that was taken before. Call it before the process opens anything that could take the number.
pub fn take_inherited(fd: RawFd) -> Option<OwnedFd> {
    let mut taken = TAKEN.lock().unwrap_or_else(PoisonError::into_inner);
    // SAFETY: F_GETFD only reads the descriptor's flags, and fails on a number that is not open.
    if fd < 3 || unsafe { libc::fcntl(fd, libc::F_GETFD) } < 0 || !taken.insert(fd) {
        return None;
    }
    // SAFETY: the number is open, is not stdio and was never handed out here. Both entry points call this
    // before they open a file, so no other owner exists.
    Some(unsafe { OwnedFd::from_raw_fd(fd) })
}

/// Chooses whether a descriptor stays open in the program this process executes next.
pub fn set_inherited(fd: &OwnedFd, inherited: bool) -> io::Result<()> {
    let flags = if inherited { 0 } else { libc::FD_CLOEXEC };
    // SAFETY: the descriptor is open for as long as it is borrowed, and F_SETFD touches no memory.
    check(unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, flags) }.into())
}

/// Marks every descriptor except stdio as closed for the next program, so a handle that hostd leaked, such as
/// its database, cannot reach the child.
pub fn seal_descriptors() -> io::Result<()> {
    let flags = libc::CLOSE_RANGE_CLOEXEC;
    // SAFETY: with CLOSE_RANGE_CLOEXEC the call closes nothing now and touches no memory.
    check(unsafe { libc::syscall(libc::SYS_close_range, 3, u32::MAX, flags) })
}

/// The kernel's Landlock ABI version. It is an error when Landlock is not built in or not turned on.
pub fn landlock_abi() -> io::Result<i64> {
    const VERSION: libc::c_uint = 1; // LANDLOCK_CREATE_RULESET_VERSION
    let none = std::ptr::null::<libc::c_void>();
    let size: libc::size_t = 0;
    // SAFETY: with the VERSION flag the kernel requires a null pointer and size 0, and reads no memory.
    let abi = unsafe { libc::syscall(libc::SYS_landlock_create_ruleset, none, size, VERSION) };
    check(abi).map(|()| abi)
}

fn check(result: libc::c_long) -> io::Result<()> {
    if result < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
