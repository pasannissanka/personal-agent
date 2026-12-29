//! What the starter and `hn` on Windows share (ADR-0054).
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

pub mod marks;
pub mod restarts;
pub mod versions;

/// EX_CONFIG of sysexits.h, as hostd uses it: starting again does not help.
pub const BAD_SETTING: u8 = 78;

/// The folder of this program, which holds `versions`.
pub fn root() -> io::Result<PathBuf> {
    let program = std::env::current_exe()?;
    let folder = program.parent().ok_or(io::ErrorKind::NotFound)?;
    Ok(folder.to_path_buf())
}

/// hostd of this version, which is also `hn`.
pub fn hostd(root: &Path, version: &str) -> Command {
    let program = root.join("versions").join(version).join("hostd");
    Command::new(program.with_extension(std::env::consts::EXE_EXTENSION))
}

/// The exit code of a program for our own. Windows has codes that do not fit.
pub fn exit_code(code: Option<i32>) -> u8 {
    code.and_then(|code| u8::try_from(code).ok()).unwrap_or(1)
}
